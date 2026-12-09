import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { createDb } from "@/db";
import { user } from "@/db/schema/auth";
import { companies } from "@/db/schema/company";
import { complianceDocuments } from "@/db/schema/compliance";
import { runComplianceGuardian } from "@/lib/compliance-guardian";
import { clearLocalMailbox, localMail } from "@/lib/ports";
import type { RuntimeEnv } from "@/lib/runtime-env";
import workerEntry from "@/server";

describe("Cloudflare Worker runtime (Miniflare via @cloudflare/vitest-plugin)", () => {
  it("serves GET / with rendered Vektor HTML and returns 404 for unknown routes", async () => {
    const home = await workerEntry.fetch(new Request("http://127.0.0.1:4173/"));
    const html = await home.text();

    expect(home.status).toBe(200);
    expect(home.headers.get("content-type")).toContain("text/html");
    expect(html).toContain("Vektor");

    const missing = await workerEntry.fetch(new Request("http://127.0.0.1:4173/does-not-exist"));
    expect(missing.status).toBe(404);

    // Better Auth 1.7.30 session endpoint against real Miniflare D1 with host allowlist.
    const sessionRes = await workerEntry.fetch(
      new Request("http://127.0.0.1:4173/api/auth/get-session"),
    );
    expect(sessionRes.status).toBe(200);
    expect(await sessionRes.json()).toBeNull();
  });

  it("runs committed Drizzle D1 migrations, R2 storage, and scheduled compliance sweep offline", async () => {
    clearLocalMailbox();
    const workerEnv = env as unknown as RuntimeEnv;
    const db = createDb(workerEnv.DB);
    const now = new Date();

    // Verify STORAGE R2 binding works offline in Miniflare.
    const r2Key = `tests/worker/${crypto.randomUUID()}.txt`;
    await workerEnv.STORAGE.put(r2Key, "compliance-doc-bytes", {
      httpMetadata: { contentType: "text/plain" },
    });
    const stored = await workerEnv.STORAGE.get(r2Key);
    expect(await stored?.text()).toBe("compliance-doc-bytes");
    await workerEnv.STORAGE.delete(r2Key);

    // Seed a company with an expiring document and run the scheduled sweep.
    const userId = `worker-u-${crypto.randomUUID()}`;
    const companyId = `worker-co-${crypto.randomUUID()}`;
    const docId = `worker-doc-${crypto.randomUUID()}`;
    await db.insert(user).values({
      id: userId,
      name: "Worker Owner",
      email: `${userId}@example.com`,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(companies).values({
      id: companyId,
      userId,
      companyName: "Worker Test Co",
      cipcNum: "2024/111111/07",
      contactEmail: "alerts@worker-test.example",
      alertsEnabled: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(complianceDocuments).values({
      id: docId,
      companyId,
      docType: "TAX_PIN",
      fileName: "tax-pin.pdf",
      expiryDate: new Date(now.getTime() + 5 * 86_400_000),
      isCompliant: true,
      createdAt: now,
      updatedAt: now,
    });

    const first = await runComplianceGuardian(workerEnv);
    expect(first).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(localMail).toHaveLength(1);
    expect(localMail[0]).toMatchObject({
      to: "alerts@worker-test.example",
      replyTo: "support@vektorhq.co.za",
    });

    // Verify GET /api/dev/mail exposes captured local mail over HTTP.
    const mailRes = await workerEntry.fetch(
      new Request("http://127.0.0.1:4173/api/dev/mail?to=alerts@worker-test.example"),
    );
    expect(mailRes.status).toBe(200);
    const mailItems = (await mailRes.json()) as Array<{ to: string; replyTo?: string }>;
    expect(mailItems).toHaveLength(1);
    expect(mailItems[0]).toMatchObject({
      to: "alerts@worker-test.example",
      replyTo: "support@vektorhq.co.za",
    });

    // Second sweep is idempotent (same threshold skipped).
    const second = await runComplianceGuardian(workerEnv);
    expect(second).toEqual({ sent: 0, skipped: 1, failed: 0 });

    // Clean up test rows.
    await db.delete(user).where(eq(user.id, userId));
  });
});
