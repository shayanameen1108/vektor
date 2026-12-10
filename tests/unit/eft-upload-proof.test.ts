import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import type { Database } from "@/db";
import { user } from "@/db/schema/auth";
import { companies } from "@/db/schema/company";
import { eftPayments, type EftPaymentRow } from "@/db/schema/eft";
import { uploadEftProof } from "@/lib/eft.server";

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

async function seedPayment(db: Database, overrides: Partial<EftPaymentRow> = {}) {
  const now = new Date();
  await db.insert(user).values({
    id: "u1",
    name: "Contractor",
    email: "contractor@example.com",
    emailVerified: true,
    role: "user",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(companies).values({
    id: "c1",
    userId: "u1",
    companyName: "Acme Builders (Pty) Ltd",
    cipcNum: "2021/123456/07",
    createdAt: now,
    updatedAt: now,
  });
  const payment: EftPaymentRow = {
    id: "pay-1",
    reference: "VEK-AB23CD",
    userId: "u1",
    userEmail: "contractor@example.com",
    companyId: "c1",
    companyName: "Acme Builders (Pty) Ltd",
    lookupKey: "tc_pro_monthly_v2",
    packageName: "Pro",
    amount: 149900,
    credits: 20,
    billingPeriod: "monthly",
    type: "subscription",
    status: "awaiting_proof",
    proofPath: null,
    proofContentType: null,
    proofFilename: null,
    rejectReason: null,
    createdAt: now,
    updatedAt: now,
    confirmedAt: null,
    confirmedBy: null,
    rejectedAt: null,
    rejectedBy: null,
    creditsGranted: null,
    processingToken: null,
    ...overrides,
  };
  await db.insert(eftPayments).values(payment);
  return payment;
}

describe("uploadEftProof", () => {
  it("deletes the uploaded R2 object when the D1 update throws", async () => {
    const db = createTestDb();
    const payment = await seedPayment(db);
    const bucket = createMemoryBucket();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const failingDb = {
      update() {
        return {
          set() {
            return {
              where() {
                return {
                  async returning() {
                    throw new Error("simulated D1 failure");
                  },
                };
              },
            };
          },
        };
      },
    } as unknown as Database;

    try {
      const result = await uploadEftProof(failingDb, bucket, {
        payment,
        userId: "u1",
        bytes: new Uint8Array([1, 2, 3]),
        contentType: "image/png",
        fileName: "proof.png",
      });

      expect(result).toEqual({
        ok: false,
        status: 500,
        detail: "Payment proof could not be saved",
      });
      expect(bucket.objects.size).toBe(0);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("cleans up the new R2 object and returns 409 when payment status changed concurrently", async () => {
    const db = createTestDb();
    const payment = await seedPayment(db);
    const bucket = createMemoryBucket();

    // Simulate another request advancing the row before our UPDATE executes.
    await db
      .update(eftPayments)
      .set({ status: "pending_review", proofPath: "eft/pay-1/proof/winner" })
      .where(eq(eftPayments.id, payment.id));

    const result = await uploadEftProof(db, bucket, {
      payment,
      userId: "u1",
      bytes: new Uint8Array([4, 5, 6]),
      contentType: "image/png",
      fileName: "loser.png",
    });

    expect(result).toEqual({
      ok: false,
      status: 409,
      detail: "Payment state changed; refresh and try again",
    });
    expect(bucket.objects.size).toBe(0);
  });

  it("replaces a rejected proof, deletes the superseded R2 object, and enters pending_review", async () => {
    const db = createTestDb();
    const payment = await seedPayment(db, {
      status: "rejected",
      proofPath: "eft/pay-1/proof/old-key",
      rejectReason: "Blurry image",
    });
    const bucket = createMemoryBucket();
    bucket.objects.set("eft/pay-1/proof/old-key", new Uint8Array([9]));

    const result = await uploadEftProof(db, bucket, {
      payment,
      userId: "u1",
      bytes: new Uint8Array([1, 2, 3, 4]),
      contentType: "application/pdf",
      fileName: "clear-proof.pdf",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payment.status).toBe("pending_review");
    expect(result.payment.rejectReason).toBeNull();
    expect(result.payment.proofFilename).toBe("clear-proof.pdf");
    expect(bucket.objects.has("eft/pay-1/proof/old-key")).toBe(false);
    expect(bucket.objects.has(result.payment.proofPath!)).toBe(true);
  });
});
