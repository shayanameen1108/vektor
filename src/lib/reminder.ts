/**
 * Compliance Guardian — reminder email domain logic
 * Ported verbatim from backend/reminder_service.py
 * Sends idempotent expiry reminders via Cloudflare Email Sending (`SEND_EMAIL`
 * via `src/lib/email.ts`), or to the local mailbox when ENVIRONMENT="local"
 * (src/lib/ports.ts). Thresholds: 30, 7, 0 days before expiry.
 */

import { and, eq, isNotNull } from "drizzle-orm";

import { createDb } from "@/db";
import { companies } from "@/db/schema/company";
import { complianceDocuments, sentReminders } from "@/db/schema/compliance";
import { sendEmail } from "@/lib/email";
import type { MailEnv } from "@/lib/runtime-env";

import { DOC_TYPE_LABEL } from "./compliance";
import {
  buildEftConfirmationHtml,
  buildEftRejectionHtml,
  buildEmailHtml,
  subjectSuffix,
} from "./reminder-template";

export const REMINDER_THRESHOLDS = [30, 7, 0] as const;
export type ReminderThreshold = (typeof REMINDER_THRESHOLDS)[number];

// ---------- Env helpers (env comes straight from the Worker binding) ----------

function getAppUrl(env: MailEnv): string {
  const raw = (env.APP_URL || "").trim();
  if (raw) return raw.replace(/\/$/, "");
  return "https://vektorhq.co.za";
}

// ---------- Threshold selection (single source of truth) ----------

/**
 * Pick the tightest applicable reminder threshold for a document.
 * Window semantics (<=0, <=7, <=30) match the original Python
 * `reminder_service.sweep_and_send` — each threshold has its own
 * idempotency row, so a doc fires 30 → 7 → 0 over time and we
 * backfill if the exact day was missed.
 * Spec wording "exactly 30/7/0" describes the threshold values,
 * not an exact-day-only fire. Centralized here to eliminate the
 * 5-site duplicated if-cascade the review flagged.
 */
export function pickThreshold(days: number | null): ReminderThreshold | null {
  if (days === null) return null;
  if (days <= 0) return 0;
  if (days <= 7) return 7;
  if (days <= 30) return 30;
  return null;
}

// ---------- Days until ----------

export function daysUntil(
  expiryDate: string | Date | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!expiryDate) return null;
  try {
    let dt: Date;
    if (expiryDate instanceof Date) {
      dt = expiryDate;
    } else {
      const raw = String(expiryDate).trim();
      if (!raw) return null;
      // Handle YYYY-MM-DD without timezone — treat as UTC midnight
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        dt = new Date(raw + "T00:00:00.000Z");
      } else {
        dt = new Date(raw.replace("Z", "+00:00"));
      }
      if (Number.isNaN(dt.getTime())) return null;
    }
    const nowMs = now.getTime();
    const diffMs = dt.getTime() - nowMs;
    // Python's (dt - now).days truncates toward -inf, equivalent to floor division
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    return days;
  } catch {
    return null;
  }
}

export { sendEmail } from "@/lib/email";

// ---------- Send one reminder ----------

export interface SendReminderResult {
  status: "sent" | "skipped" | "failed";
  reason?: string;
  to?: string;
  messageId?: string | null;
  threshold?: number;
  error?: string | null;
  sentAt?: string;
}

export async function sendDocumentReminder(
  db: ReturnType<typeof createDb>,
  env: MailEnv,
  company: {
    id: string;
    companyName: string;
    contactEmail?: string | null;
    alertsEnabled?: boolean | null;
  },
  document: {
    id: string;
    docType: string;
    fileName: string;
    expiryDate: Date | string | null;
    isCompliant?: boolean | null;
  },
  threshold: number,
  force = false,
): Promise<SendReminderResult> {
  const toEmail = (company.contactEmail || "").trim();
  if (!toEmail) {
    return { status: "skipped", reason: "no contact_email on company" };
  }

  // If document has no expiry, skip
  if (!document.expiryDate) {
    return { status: "skipped", reason: "no expiry_date on document" };
  }

  // Eligibility via isCompliant — treat false as ineligible for reminders
  // This ensures vault expiry state drives reminder eligibility
  if (document.isCompliant === false) {
    return { status: "skipped", reason: "document not compliant" };
  }

  const companyId = company.id;
  const documentId = document.id;

  const docLabel = DOC_TYPE_LABEL[document.docType] ?? document.docType;
  const suffix = subjectSuffix(threshold);
  const subject = `[Vektor] ${docLabel} · ${suffix}`;

  // Format expiry for HTML — handle Date or string
  let expiryIso: string;
  if (document.expiryDate instanceof Date) {
    expiryIso = document.expiryDate.toISOString().slice(0, 10);
  } else {
    const d = new Date(String(document.expiryDate).replace("Z", "+00:00"));
    expiryIso = Number.isNaN(d.getTime())
      ? String(document.expiryDate)
      : d.toISOString().slice(0, 10);
  }

  const appUrl = getAppUrl(env);
  const html = buildEmailHtml({
    companyName: company.companyName || "Bidder",
    docType: document.docType,
    docFile: document.fileName,
    expiryDateIso: expiryIso,
    threshold,
    appUrl,
  });

  const claimId = crypto.randomUUID();
  if (!force) {
    const claimed = await db
      .insert(sentReminders)
      .values({
        id: claimId,
        companyId,
        documentId,
        threshold,
        sentAt: new Date(),
        resendId: null,
        toEmail,
      })
      .onConflictDoNothing()
      .returning({ id: sentReminders.id });
    if (!claimed[0]) {
      return { status: "skipped", reason: "already sent", threshold };
    }
  }

  let messageId: string | null = null;
  let error: string | null = null;
  try {
    messageId = await sendEmail(env, { to: toEmail, subject, html });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    error = msg;
    if (!force) {
      await db.delete(sentReminders).where(eq(sentReminders.id, claimId));
    }
    return { status: "failed", error, threshold, to: toEmail };
  }

  if (!force && messageId) {
    try {
      // Stored in the existing `resendId` column to preserve live D1 schema compatibility.
      await db
        .update(sentReminders)
        .set({ resendId: messageId, toEmail })
        .where(eq(sentReminders.id, claimId));
    } catch (e) {
      console.warn({ what: "reminder_provider_id_update_failed", claimId, error: e });
    }
  }

  return { status: "sent", to: toEmail, messageId, threshold };
}

// ---------- EFT payment emails (admin confirm / reject) ----------

/**
 * Best-effort transactional email for an EFT admin decision. Never throws —
 * a failed notification must not fail the confirmation itself.
 */
export async function sendEftDecisionEmail(
  env: MailEnv,
  args: {
    to: string;
    type: "eft_confirmation" | "eft_rejection";
    reference: string;
    packageName: string;
    amountRands: number;
    creditsGranted?: number;
    companyName?: string;
    reason?: string;
  },
): Promise<void> {
  const appUrl = getAppUrl(env);
  const html =
    args.type === "eft_confirmation"
      ? buildEftConfirmationHtml({
          reference: args.reference,
          packageName: args.packageName,
          amountRands: args.amountRands,
          creditsGranted: args.creditsGranted ?? 0,
          companyName: args.companyName ?? "",
          appUrl,
        })
      : buildEftRejectionHtml({
          reference: args.reference,
          packageName: args.packageName,
          amountRands: args.amountRands,
          reason: args.reason ?? "",
          appUrl,
        });
  const subject =
    args.type === "eft_confirmation"
      ? `[Vektor] Payment confirmed — ${args.reference}`
      : `[Vektor] Payment couldn't be confirmed — ${args.reference}`;
  try {
    await sendEmail(env, { to: args.to, subject, html });
  } catch (e) {
    console.error({ what: "eft_decision_email_failed", type: args.type, to: args.to, error: e });
  }
}

// ---------- Sweep ----------

export async function sweepAndSend(
  db: ReturnType<typeof createDb>,
  env: MailEnv,
  now: Date = new Date(),
): Promise<{
  sent: number;
  skipped: number;
  failed: number;
  details: Array<SendReminderResult & { companyId: string; documentId: string; threshold: number }>;
}> {
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const details: Array<
    SendReminderResult & { companyId: string; documentId: string; threshold: number }
  > = [];

  const enabledCompanies = await db
    .select()
    .from(companies)
    .where(and(eq(companies.alertsEnabled, true), isNotNull(companies.contactEmail)));

  for (const company of enabledCompanies) {
    if (!company.contactEmail?.trim()) continue;

    const docs = await db
      .select()
      .from(complianceDocuments)
      .where(eq(complianceDocuments.companyId, company.id));

    for (const doc of docs) {
      if (!doc.expiryDate) continue;
      // Skip non-compliant docs — vault state drives eligibility
      if (doc.isCompliant === false) continue;

      const days = daysUntil(doc.expiryDate, now);
      if (days === null) continue;

      const threshold = pickThreshold(days);
      if (threshold === null) continue;

      const result = await sendDocumentReminder(
        db,
        env,
        {
          id: company.id,
          companyName: company.companyName,
          contactEmail: company.contactEmail,
          alertsEnabled: company.alertsEnabled,
        },
        {
          id: doc.id,
          docType: doc.docType,
          fileName: doc.fileName,
          expiryDate: doc.expiryDate as Date,
          isCompliant: doc.isCompliant as boolean,
        },
        threshold,
        false,
      );

      details.push({ ...result, companyId: company.id, documentId: doc.id, threshold });

      if (result.status === "sent") sent++;
      else if (result.status === "skipped") skipped++;
      else failed++;
    }
  }

  return { sent, skipped, failed, details };
}
