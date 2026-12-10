import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import { createDb } from "@/db";
import { companies } from "@/db/schema/company";
import { createCompanyWithTrialCredits } from "@/lib/companies.server";
import { companyInputSchema, firstIssueMessage, toApiCompany } from "@/lib/company-validation";
import { requireUser } from "@/lib/server-auth";

export const Route = createFileRoute("/api/companies/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const session = await requireUser(request);
        if (session instanceof Response) return session;

        // Always owner-scoped — this is the user-side list behind /setup,
        // /analyze and the dashboard. Admins keep their own companies here
        // exactly like everyone else; cross-tenant browsing lives in
        // /api/admin/companies.
        const db = createDb(env.DB);
        const rows = await db
          .select()
          .from(companies)
          .where(eq(companies.userId, session.user.id))
          .orderBy(companies.createdAt);
        return Response.json(rows.map(toApiCompany));
      },
      POST: async ({ request }) => {
        const session = await requireUser(request);
        if (session instanceof Response) return session;

        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!body) return Response.json({ detail: "Invalid JSON" }, { status: 400 });

        const parsed = companyInputSchema.safeParse(body);
        if (!parsed.success) {
          return Response.json({ detail: firstIssueMessage(parsed.error) }, { status: 400 });
        }

        const db = createDb(env.DB);
        const created = await createCompanyWithTrialCredits(
          db,
          { userId: session.user.id, data: parsed.data },
          env.DB,
        );
        return Response.json(toApiCompany(created), { status: 201 });
      },
    },
  },
});
