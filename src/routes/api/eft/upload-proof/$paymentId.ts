import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import { createDb } from "@/db";
import { ALLOWED_PROOF_TYPES, MAX_PROOF_BYTES } from "@/lib/eft";
import { toApiEftPayment } from "@/lib/eft-api";
import { uploadEftProof } from "@/lib/eft.server";
import { fetchOwnedEftPayment } from "@/lib/ownership";
import { requireUser } from "@/lib/server-auth";

export const Route = createFileRoute("/api/eft/upload-proof/$paymentId")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const session = await requireUser(request);
        if (session instanceof Response) return session;

        const db = createDb(env.DB);
        const owned = await fetchOwnedEftPayment(db, params.paymentId, session);
        if (owned instanceof Response) return owned;
        const payment = owned.payment;
        if (payment.status !== "awaiting_proof" && payment.status !== "rejected") {
          return Response.json(
            { detail: `Cannot upload proof for a ${payment.status} payment` },
            { status: 400 },
          );
        }

        const formData = await request.formData().catch(() => null);
        if (!formData) return Response.json({ detail: "Invalid form data" }, { status: 400 });

        const file = formData.get("file");
        if (!(file instanceof File)) {
          return Response.json({ detail: "File is required" }, { status: 400 });
        }

        const contentType = file.type.toLowerCase();
        if (!Object.hasOwn(ALLOWED_PROOF_TYPES, contentType)) {
          return Response.json(
            { detail: "Proof must be a PDF, PNG, JPG, or WEBP file" },
            { status: 400 },
          );
        }

        if (file.size === 0) {
          return Response.json({ detail: "Uploaded file is empty" }, { status: 400 });
        }
        if (file.size > MAX_PROOF_BYTES) {
          return Response.json({ detail: "File too large (max 10MB)" }, { status: 400 });
        }

        const bytes = new Uint8Array(await file.arrayBuffer());
        const result = await uploadEftProof(db, env.STORAGE, {
          payment,
          userId: session.user.id,
          bytes,
          contentType,
          fileName: file.name,
        });
        if (!result.ok) {
          return Response.json({ detail: result.detail }, { status: result.status });
        }
        return Response.json(toApiEftPayment(result.payment));
      },
    },
  },
});
