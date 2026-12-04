import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import type { Database } from "@/db";
import { user } from "@/db/schema/auth";
import { companies } from "@/db/schema/company";
import { complianceDocuments, sentReminders } from "@/db/schema/compliance";
import { replaceComplianceDocument } from "@/lib/compliance.server";

import { createTestDb } from "../helpers/test-db";

function createMemoryBucket() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, value: Uint8Array) {
      objects.set(key, value);
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };
}

async function seedCompany(db: Database) {
  const now = new Date();
  await db.insert(user).values({
    id: "u1",
    name: "Owner",
    email: "owner@example.com",
    emailVerified: true,
    role: "user",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(companies).values({
    id: "c1",
    userId: "u1",
    companyName: "Vektor Builders (Pty) Ltd",
    cipcNum: "2022/654321/07",
    createdAt: now,
    updatedAt: now,
  });
}

describe("replaceComplianceDocument", () => {
  it("replaces an existing document, clears its reminders, and deletes its old R2 object", async () => {
    const db = createTestDb();
    await seedCompany(db);
    const bucket = createMemoryBucket();
    const now = new Date();

    await db.insert(complianceDocuments).values({
      id: "doc-old",
      companyId: "c1",
      docType: "TAX_PIN",
      fileName: "old-tax.pdf",
      storageKey: "compliance/c1/doc-old",
      expiryDate: new Date("2027-01-01T00:00:00Z"),
      isCompliant: true,
      scopeKey: "",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(sentReminders).values({
      id: "rem-1",
      companyId: "c1",
      documentId: "doc-old",
      threshold: 30,
      sentAt: now,
      toEmail: "owner@example.com",
    });
    bucket.objects.set("compliance/c1/doc-old", new Uint8Array([1]));

    const result = await replaceComplianceDocument(db, bucket, {
      companyId: "c1",
      docType: "TAX_PIN",
      fileName: "new-tax.png",
      contentType: "image/png",
      bytes: new Uint8Array([2, 3]),
      expiryDate: new Date("2028-01-01T00:00:00Z"),
      isCompliant: true,
      bargainingCouncil: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.fileName).toBe("new-tax.png");
    expect(bucket.objects.has("compliance/c1/doc-old")).toBe(false);
    expect(bucket.objects.has(result.document.storageKey!)).toBe(true);

    const remainingReminders = await db
      .select()
      .from(sentReminders)
      .where(eq(sentReminders.companyId, "c1"));
    expect(remainingReminders).toHaveLength(0);
  });

  it("does not delete or orphan a concurrent upload that replaced the same slot mid-flight", async () => {
    const db = createTestDb();
    await seedCompany(db);
    const bucket = createMemoryBucket();
    const now = new Date();

    // Seed original doc-v1.
    await db.insert(complianceDocuments).values({
      id: "doc-v1",
      companyId: "c1",
      docType: "TAX_PIN",
      fileName: "v1.png",
      storageKey: "compliance/c1/doc-v1",
      expiryDate: new Date("2027-01-01T00:00:00Z"),
      isCompliant: true,
      scopeKey: "",
      createdAt: now,
      updatedAt: now,
    });
    bucket.objects.set("compliance/c1/doc-v1", new Uint8Array([1]));

    // Simulate Request B winning right after Request A reads `superseded = [doc-v1]`
    // and writes its bytes to R2, before Request A executes its D1 batch.
    const racingBucket = {
      async put(key: string, value: Uint8Array) {
        await bucket.put(key, value);
        // Concurrent Request B replaces doc-v1 with doc-v2 while A is in flight.
        await db.delete(complianceDocuments).where(eq(complianceDocuments.id, "doc-v1"));
        await db.insert(complianceDocuments).values({
          id: "doc-v2",
          companyId: "c1",
          docType: "TAX_PIN",
          fileName: "v2-winner.png",
          storageKey: "compliance/c1/doc-v2",
          expiryDate: new Date("2028-06-01T00:00:00Z"),
          isCompliant: true,
          scopeKey: "",
          createdAt: now,
          updatedAt: now,
        });
        bucket.objects.set("compliance/c1/doc-v2", new Uint8Array([2]));
      },
      delete: (key: string) => bucket.delete(key),
    };

    const resultA = await replaceComplianceDocument(db, racingBucket, {
      companyId: "c1",
      docType: "TAX_PIN",
      fileName: "v2-loser.png",
      contentType: "image/png",
      bytes: new Uint8Array([3]),
      expiryDate: new Date("2028-07-01T00:00:00Z"),
      isCompliant: true,
      bargainingCouncil: null,
    });

    // Request A must hit 409, clean up its own R2 object, and leave doc-v2 untouched.
    expect(resultA).toEqual({
      ok: false,
      status: 409,
      detail: "A document of this type is already on file",
    });

    const rows = await db
      .select()
      .from(complianceDocuments)
      .where(eq(complianceDocuments.companyId, "c1"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("doc-v2");
    expect(bucket.objects.has("compliance/c1/doc-v2")).toBe(true);
    // Only doc-v1 (still in memory bucket because simulated B didn't delete it) and doc-v2 remain;
    // Request A's uploaded object was cleaned up (no orphan).
    expect([...bucket.objects.keys()].sort()).toEqual([
      "compliance/c1/doc-v1",
      "compliance/c1/doc-v2",
    ]);
  });
});
