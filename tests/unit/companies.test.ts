import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { user } from "@/db/schema/auth";
import { companies } from "@/db/schema/company";
import { complianceDocuments } from "@/db/schema/compliance";
import { companyCredits } from "@/db/schema/credits";
import { eftPayments } from "@/db/schema/eft";
import { tenders } from "@/db/schema/tender";
import { createCompanyWithTrialCredits, deleteCompanyCascade } from "@/lib/companies.server";
import { companyInputSchema } from "@/lib/company-validation";

import { createTestDb } from "../helpers/test-db";

describe("companies.server", () => {
  it("creates a company and grants 5 free trial credits atomically", async () => {
    const db = createTestDb();
    const now = new Date();
    await db.insert(user).values({
      id: "u1",
      name: "Founder",
      email: "founder@example.com",
      emailVerified: true,
      role: "user",
      createdAt: now,
      updatedAt: now,
    });

    const data = companyInputSchema.parse({
      company_name: "KwaZulu Civils (Pty) Ltd",
      cipc_num: "2023/111222/07",
      contact_email: "ops@kwazulu.co.za",
      bbbee_level: 1,
      bargaining_councils: ["BCCEI"],
    });

    const created = await createCompanyWithTrialCredits(db, { userId: "u1", data });
    expect(created.companyName).toBe("KwaZulu Civils (Pty) Ltd");
    expect(created.cipcNum).toBe("2023/111222/07");

    const creditsRow = (
      await db.select().from(companyCredits).where(eq(companyCredits.companyId, created.id))
    )[0];
    expect(creditsRow?.credits).toBe(5);
  });

  it("cascades company deletion across DB rows and all owned R2 objects", async () => {
    const db = createTestDb();
    const now = new Date();
    await db.insert(user).values({
      id: "u1",
      name: "Founder",
      email: "founder@example.com",
      emailVerified: true,
      role: "user",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(companies).values({
      id: "c1",
      userId: "u1",
      companyName: "Cascade Co (Pty) Ltd",
      cipcNum: "2021/123456/07",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(complianceDocuments).values({
      id: "d1",
      companyId: "c1",
      docType: "TAX_PIN",
      fileName: "tax.pdf",
      storageKey: "compliance/c1/d1",
      scopeKey: "",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(tenders).values({
      id: "t1",
      companyId: "c1",
      title: "Road Upgrade",
      fitScore: 85,
      pdfStorageKey: "tenders/c1/t1.pdf",
      returnableStatus: JSON.stringify({
        "SBD 4": {
          verified: true,
          verified_at: now.toISOString(),
          doc_ref: "returnables/t1/sbd4.pdf",
        },
      }),
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(eftPayments).values({
      id: "p1",
      reference: "VEK-AA22BB",
      userId: "u1",
      userEmail: "founder@example.com",
      companyId: "c1",
      companyName: "Cascade Co (Pty) Ltd",
      lookupKey: "tc_pro_monthly_v2",
      packageName: "Pro",
      amount: 149900,
      credits: 20,
      billingPeriod: "monthly",
      type: "subscription",
      status: "pending_review",
      proofPath: "eft/p1/proof/receipt.pdf",
      createdAt: now,
      updatedAt: now,
    });

    const deletedKeys: string[] = [];
    const bucket = {
      async delete(key: string) {
        deletedKeys.push(key);
      },
    };

    const outcome = await deleteCompanyCascade(db, bucket, "c1");
    expect(outcome).toEqual({
      ok: true,
      id: "c1",
      cascaded: { documents: 1, tenders: 1 },
    });
    expect(deletedKeys.sort()).toEqual([
      "compliance/c1/d1",
      "eft/p1/proof/receipt.pdf",
      "returnables/t1/sbd4.pdf",
      "tenders/c1/t1.pdf",
    ]);

    const missing = await deleteCompanyCascade(db, bucket, "c1");
    expect(missing).toEqual({ ok: false, status: 404, detail: "Company not found" });
  });
});
