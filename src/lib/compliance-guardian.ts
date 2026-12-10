import { createDb } from "@/db";
import { sweepAndSend } from "@/lib/reminder";
import type { RuntimeEnv } from "@/lib/runtime-env";

/**
 * Compliance Guardian scheduled sweep (08:00 SAST / `0 6 * * *` UTC).
 * Logs structured outcomes and rethrows on failure so Cloudflare Workers Cron
 * observability marks failed runs.
 */
export async function runComplianceGuardian(env: RuntimeEnv): Promise<{
  sent: number;
  skipped: number;
  failed: number;
}> {
  try {
    const { sent, skipped, failed } = await sweepAndSend(createDb(env.DB), env);
    console.log({ what: "compliance_sweep_done", sent, skipped, failed });
    return { sent, skipped, failed };
  } catch (error) {
    console.error({ what: "compliance_sweep_failed", error });
    throw error;
  }
}
