import { describe, expect, it, vi } from "vite-plus/test";

import type { Database } from "@/db";
import { user } from "@/db/schema/auth";
import { companies } from "@/db/schema/company";
import { complianceDocuments } from "@/db/schema/compliance";
import { sendDocumentReminder } from "@/lib/reminder";
import type { EmailSender } from "@/lib/runtime-env";

import { createTestDb } from "../helpers/test-db";

async function seed(db: Database): Promise<{ companyId: string; documentId: string }> {
  const now = new Date();
  await db.insert(user).values({
    id: "u-1",
    name: "Owner",
    email: "owner@example.com",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(companies).values({
    id: "co-1",
    userId: "u-1",
    companyName: "Expiry Co",
    cipcNum: "2021/123456/07",
    contactEmail: "compliance@example.com",
    alertsEnabled: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(complianceDocuments).values({
    id: "doc-1",
    companyId: "co-1",
    docType: "TAX_PIN",
    fileName: "tax-pin.pdf",
    expiryDate: new Date(now.getTime() + 7 * 86_400_000),
    isCompliant: true,
    createdAt: now,
    updatedAt: now,
  });
  return { companyId: "co-1", documentId: "doc-1" };
}

function sendOnce(
  db: Database,
  ids: { companyId: string; documentId: string },
  sendMock: ReturnType<typeof vi.fn<EmailSender["send"]>>,
) {
  return sendDocumentReminder(
    db,
    { SEND_EMAIL: { send: sendMock } },
    {
      id: ids.companyId,
      companyName: "Expiry Co",
      contactEmail: "compliance@example.com",
      alertsEnabled: true,
    },
    {
      id: ids.documentId,
      docType: "TAX_PIN",
      fileName: "tax-pin.pdf",
      expiryDate: "2026-09-02",
      isCompliant: true,
    },
    7,
  );
}

describe("reminder threshold idempotency through the public send", () => {
  it("does not resend a threshold the sweep already recorded", async () => {
    const db = createTestDb();
    const ids = await seed(db);
    const sendMock = vi.fn<EmailSender["send"]>().mockResolvedValue({ messageId: "cf_first" });

    await expect(sendOnce(db, ids, sendMock)).resolves.toMatchObject({
      status: "sent",
      threshold: 7,
      messageId: "cf_first",
    });
    await expect(sendOnce(db, ids, sendMock)).resolves.toMatchObject({
      status: "skipped",
      reason: "already sent",
      threshold: 7,
    });
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["transport errors", () => Promise.reject(new Error("E_DAILY_LIMIT_EXCEEDED"))],
    ["responses without a provider id", () => Promise.resolve({ messageId: "" })],
  ])("releases the claim after %s so a later sweep can retry", async (_name, failSend) => {
    const db = createTestDb();
    const ids = await seed(db);
    const sendMock = vi
      .fn<EmailSender["send"]>()
      .mockImplementationOnce(failSend)
      .mockResolvedValueOnce({ messageId: "cf_retry" });

    await expect(sendOnce(db, ids, sendMock)).resolves.toMatchObject({
      status: "failed",
      threshold: 7,
    });

    // The claim was released, so the retry really sends — observable in the
    // returned outcome and in a single new provider call.
    await expect(sendOnce(db, ids, sendMock)).resolves.toMatchObject({
      status: "sent",
      threshold: 7,
      messageId: "cf_retry",
    });
    expect(sendMock).toHaveBeenCalledTimes(2);

    await expect(sendOnce(db, ids, sendMock)).resolves.toMatchObject({
      status: "skipped",
      reason: "already sent",
      threshold: 7,
    });
  });
});
