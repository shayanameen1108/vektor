import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import { createDb } from "@/db";
import {
  DOC_TYPES,
  NEEDS_EXPIRY_TYPES,
  type DocType,
  VALID_DOC_TYPES,
  validateBargainingCouncil,
} from "@/lib/compliance";
import { replaceComplianceDocument } from "@/lib/compliance.server";
import { toApiDoc } from "@/lib/document-api";
import { fetchOwnedCompany } from "@/lib/ownership";
import { asString } from "@/lib/request-utils";
import { requireUser } from "@/lib/server-auth";

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED_VAULT_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);
const ALLOWED_VAULT_EXT = /\.(pdf|jpe?g|png)$/i;

export const Route = createFileRoute("/api/documents/upload")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const session = await requireUser(request);
        if (session instanceof Response) return session;
        const formData = await request.formData().catch(() => null);
        if (!formData) return Response.json({ detail: "Invalid form data" }, { status: 400 });

        const file = formData.get("file");
        const companyId = asString(formData.get("company_id"));
        const docType = asString(formData.get("doc_type")).trim().toUpperCase();
        const expiryRaw = asString(formData.get("expiry_date")).trim();
        const complianceValue = formData.get("is_compliant");
        const isCompliant =
          typeof complianceValue === "string"
            ? !["false", "0", "no"].includes(complianceValue.toLowerCase())
            : true;
        const councilValue = formData.get("bargaining_council");

        if (!(file instanceof File) || !file.name)
          return Response.json({ detail: "File is required" }, { status: 400 });
        if (file.size === 0)
          return Response.json({ detail: "Uploaded file is empty" }, { status: 400 });
        if (file.size > MAX_DOCUMENT_BYTES) {
          return Response.json({ detail: "Document is too large (max 10MB)" }, { status: 400 });
        }
        if (!ALLOWED_VAULT_TYPES.has(file.type) && !ALLOWED_VAULT_EXT.test(file.name)) {
          return Response.json(
            { detail: "Only PDF, JPEG, and PNG files are accepted" },
            { status: 400 },
          );
        }
        if (!companyId) return Response.json({ detail: "company_id is required" }, { status: 400 });
        if (!VALID_DOC_TYPES.has(docType)) {
          return Response.json(
            { detail: `Invalid doc_type. Must be one of ${DOC_TYPES.join(", ")}` },
            { status: 400 },
          );
        }
        const needsExpiry = NEEDS_EXPIRY_TYPES.has(docType as DocType);
        let expiryDate: Date | null = null;
        if (expiryRaw) {
          const parsed = new Date(expiryRaw);
          if (Number.isNaN(parsed.getTime())) {
            return Response.json({ detail: "Invalid expiry_date format" }, { status: 400 });
          }
          expiryDate = parsed;
        } else if (needsExpiry) {
          return Response.json(
            { detail: "expiry_date is required for this document type" },
            { status: 400 },
          );
        }

        let council: string | null;
        try {
          council = validateBargainingCouncil(
            docType,
            typeof councilValue === "string" ? councilValue : null,
          );
        } catch (error) {
          return Response.json(
            { detail: error instanceof Error ? error.message : "Invalid bargaining council" },
            { status: 400 },
          );
        }

        const db = createDb(env.DB);
        const company = await fetchOwnedCompany(db, companyId, session);
        if (company instanceof Response) return company;

        const bytes = new Uint8Array(await file.arrayBuffer());
        const result = await replaceComplianceDocument(db, env.STORAGE, {
          companyId,
          docType: docType as DocType,
          fileName: file.name,
          contentType: file.type || "application/octet-stream",
          bytes,
          expiryDate,
          isCompliant,
          bargainingCouncil: council,
        });
        if (!result.ok) {
          return Response.json({ detail: result.detail }, { status: result.status });
        }
        return Response.json(toApiDoc(result.document), { status: 201 });
      },
    },
  },
});
