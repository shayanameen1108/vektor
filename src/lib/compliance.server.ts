import { and, eq, inArray } from "drizzle-orm";

import type { Database } from "@/db";
import {
  complianceDocuments,
  sentReminders,
  type ComplianceDocumentRow,
} from "@/db/schema/compliance";
import {
  NEEDS_EXPIRY_TYPES,
  type DocType,
  extractBbbeeLevelFromText,
  extractExpiryFromText,
  extractTextFromPdfBytes,
  isBcGos,
} from "@/lib/compliance";
import { deleteQuietly } from "@/lib/r2-response";

export interface StoragePutDeleteBucket {
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

export type ReplaceComplianceDocumentResult =
  | { ok: true; document: ComplianceDocumentRow }
  | { ok: false; status: 409 | 500; detail: string };

/**
 * Store a compliance document in R2 and atomically replace only the exact
 * previously captured rows for `(companyId, docType, scopeKey)`. Constraining
 * the D1 delete to captured `superseded` IDs ensures a concurrent upload
 * cannot have its row silently deleted (which would orphan its R2 object);
 * instead the unique index raises 409 and our own R2 object is cleaned up.
 */
export async function replaceComplianceDocument(
  db: Database,
  bucket: StoragePutDeleteBucket,
  input: {
    companyId: string;
    docType: DocType;
    fileName: string;
    contentType: string;
    bytes: Uint8Array;
    expiryDate: Date | null;
    isCompliant: boolean;
    bargainingCouncil: string | null;
    extractText?: (bytes: Uint8Array, maxPages?: number) => Promise<string>;
  },
): Promise<ReplaceComplianceDocumentResult> {
  const {
    companyId,
    docType,
    fileName,
    contentType,
    bytes,
    expiryDate,
    isCompliant,
    bargainingCouncil,
  } = input;
  const pdf = contentType === "application/pdf" || fileName.toLowerCase().endsWith(".pdf");
  let extractedLevel: number | null = null;
  let extractedExpiryDate: Date | null = null;
  if (pdf && (NEEDS_EXPIRY_TYPES.has(docType) || docType === "BBBEE")) {
    try {
      const extract = input.extractText ?? extractTextFromPdfBytes;
      const text = await extract(bytes, 5);
      if (NEEDS_EXPIRY_TYPES.has(docType)) {
        const iso = extractExpiryFromText(text);
        if (iso) {
          const extracted = new Date(iso);
          if (!Number.isNaN(extracted.getTime())) extractedExpiryDate = extracted;
        }
      }
      if (docType === "BBBEE") extractedLevel = extractBbbeeLevelFromText(text);
    } catch {
      // Extraction is advisory; an unreadable PDF must not block vault storage.
    }
  }

  const scopeKey = isBcGos(docType) ? bargainingCouncil! : "";
  const superseded = await db
    .select()
    .from(complianceDocuments)
    .where(
      and(
        eq(complianceDocuments.companyId, companyId),
        eq(complianceDocuments.docType, docType),
        eq(complianceDocuments.scopeKey, scopeKey),
      ),
    );
  const supersededIds = superseded.map((document) => document.id);

  const id = crypto.randomUUID();
  const storageKey = `compliance/${companyId}/${id}`;
  try {
    await bucket.put(storageKey, bytes, { httpMetadata: { contentType } });
  } catch (error) {
    console.error({
      what: "compliance_document_r2_put_failed",
      companyId,
      docType,
      key: storageKey,
      error,
    });
    return { ok: false, status: 500, detail: "File storage failed" };
  }

  const now = new Date();
  const insertDocument = db
    .insert(complianceDocuments)
    .values({
      id,
      companyId,
      docType,
      fileName,
      storageKey,
      expiryDate,
      isCompliant,
      bargainingCouncil,
      scopeKey,
      extractedBbbeeLevel: extractedLevel,
      extractedExpiryDate,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  let created: ComplianceDocumentRow | undefined;
  try {
    if (supersededIds.length > 0) {
      const [, , insertedRows] = await db.batch([
        db.delete(sentReminders).where(inArray(sentReminders.documentId, supersededIds)),
        db.delete(complianceDocuments).where(inArray(complianceDocuments.id, supersededIds)),
        insertDocument,
      ]);
      created = insertedRows[0];
    } else {
      const insertedRows = await insertDocument;
      created = insertedRows[0];
    }
  } catch (error) {
    await deleteQuietly(bucket, storageKey, "compliance document");
    if (isUniqueConstraintError(error)) {
      return {
        ok: false,
        status: 409,
        detail: "A document of this type is already on file",
      };
    }
    console.error({
      what: "compliance_document_db_replace_failed",
      companyId,
      docType,
      key: storageKey,
      error,
    });
    return { ok: false, status: 500, detail: "Document could not be saved" };
  }

  if (!created) {
    await deleteQuietly(bucket, storageKey, "compliance document");
    return { ok: false, status: 500, detail: "Document could not be saved" };
  }

  await Promise.all(
    superseded
      .map((document) => document.storageKey)
      .filter((key): key is string => Boolean(key) && key !== storageKey)
      .map((key) => deleteQuietly(bucket, key, "compliance document")),
  );

  return { ok: true, document: created };
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const messages = [error.message];
  if (error.cause instanceof Error) messages.push(error.cause.message);
  return messages.some(
    (msg) =>
      msg.includes("compliance_company_type_scope_unique") ||
      msg.includes("UNIQUE constraint failed"),
  );
}
