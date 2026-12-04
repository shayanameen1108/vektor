import { eq, inArray } from "drizzle-orm";

import type { Database } from "@/db";
import { complianceDocuments } from "@/db/schema/compliance";
import { companies, type CompanyRow } from "@/db/schema/company";
import { companyCredits } from "@/db/schema/credits";
import { eftPayments } from "@/db/schema/eft";
import { tenders } from "@/db/schema/tender";
import type { CompanyInput } from "@/lib/company-validation";
import { deleteQuietly } from "@/lib/r2-response";
import { claimPendingReferralRewards } from "@/lib/referral";
import { returnableDocKeys } from "@/lib/tender-returnables";

export interface CompanyR2Summary {
  keys: string[];
  documentCount: number;
  tenderCount: number;
}

/** Collect all R2 keys owned by the given companies before FK cascade deletes their rows. */
export async function collectCompanyR2Keys(
  db: Database,
  companyIds: string[],
  options: { includeEftProofs?: boolean } = {},
): Promise<CompanyR2Summary> {
  if (companyIds.length === 0) {
    return { keys: [], documentCount: 0, tenderCount: 0 };
  }
  const docs = await db
    .select({ storageKey: complianceDocuments.storageKey })
    .from(complianceDocuments)
    .where(inArray(complianceDocuments.companyId, companyIds));
  const tenderRows = await db
    .select({ pdfStorageKey: tenders.pdfStorageKey, returnableStatus: tenders.returnableStatus })
    .from(tenders)
    .where(inArray(tenders.companyId, companyIds));
  const keys: string[] = [];
  for (const doc of docs) {
    if (doc.storageKey) keys.push(doc.storageKey);
  }
  for (const tender of tenderRows) {
    if (tender.pdfStorageKey) keys.push(tender.pdfStorageKey);
    keys.push(...returnableDocKeys(tender.returnableStatus));
  }
  if (options.includeEftProofs) {
    const proofs = await db
      .select({ proofPath: eftPayments.proofPath })
      .from(eftPayments)
      .where(inArray(eftPayments.companyId, companyIds));
    for (const proof of proofs) {
      if (proof.proofPath) keys.push(proof.proofPath);
    }
  }
  return { keys, documentCount: docs.length, tenderCount: tenderRows.length };
}

/**
 * Create a company and grant its 5 free trial credits atomically in one D1
 * batch, then claim any pending referral rewards for the owner.
 */
export async function createCompanyWithTrialCredits(
  db: Database,
  input: { userId: string; data: CompanyInput },
  d1: D1Database = db.$client,
): Promise<CompanyRow> {
  const now = new Date();
  const id = crypto.randomUUID();
  const { data } = input;

  // Company + trial credits in one D1 batch so a retry after a partial
  // write cannot skip the free credits.
  const [inserted] = await db.batch([
    db
      .insert(companies)
      .values({
        id,
        userId: input.userId,
        companyName: data.company_name,
        cipcNum: data.cipc_num,
        csdMaaaNum: data.csd_maaa_num ?? null,
        sarsTcsPin: data.sars_tcs_pin ?? null,
        cidbCrsNum: data.cidb_crs_num ?? null,
        bbbeeLevel: data.bbbee_level ?? null,
        contactEmail: data.contact_email ?? null,
        contactPhone: data.contact_phone ?? null,
        authorisedSignatoryName: data.authorised_signatory_name ?? null,
        authorisedSignatoryPosition: data.authorised_signatory_position ?? null,
        bargainingCouncils: data.bargaining_councils
          ? JSON.stringify(data.bargaining_councils)
          : null,
        preferredPppfaSystem: data.preferred_pppfa_system ?? null,
        alertsEnabled: data.alerts_enabled ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
    db.insert(companyCredits).values({ companyId: id, credits: 5, updatedAt: now }),
  ]);

  try {
    await claimPendingReferralRewards(
      db,
      { referrerUserId: input.userId, referrerCompanyId: id },
      d1,
    );
  } catch (error) {
    console.error({
      what: "claim_pending_referral_rewards_failed",
      userId: input.userId,
      companyId: id,
      error,
    });
  }

  return inserted[0]!;
}

export type DeleteCompanyOutcome =
  | { ok: true; id: string; cascaded: { documents: number; tenders: number } }
  | { ok: false; status: 404; detail: string };

/**
 * Admin company deletion: collect R2 keys before FK cascade removes child
 * rows, delete the company, then clean up R2 objects.
 */
export async function deleteCompanyCascade(
  db: Database,
  bucket: { delete(key: string): Promise<unknown> },
  companyId: string,
): Promise<DeleteCompanyOutcome> {
  const { keys, documentCount, tenderCount } = await collectCompanyR2Keys(db, [companyId], {
    includeEftProofs: true,
  });

  // documents/tenders/credits/sent_reminders/eft_payments cascade via FK.
  const deleted = await db
    .delete(companies)
    .where(eq(companies.id, companyId))
    .returning({ id: companies.id });
  if (deleted.length === 0) {
    return { ok: false, status: 404, detail: "Company not found" };
  }

  await Promise.all(keys.map((key) => deleteQuietly(bucket, key, "company cascade object")));
  return {
    ok: true,
    id: companyId,
    cascaded: { documents: documentCount, tenders: tenderCount },
  };
}
