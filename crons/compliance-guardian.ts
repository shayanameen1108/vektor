import { defineScheduled } from "void";

import { createDb } from "@/db";
import type { RuntimeEnv } from "@/lib/runtime-env";
import { sweepAndSend } from "@/lib/reminder";

/** Compliance Guardian: daily reminders at 08:00 SAST (0 6 * * * UTC). */
export const cron = "0 6 * * *";

export default defineScheduled(async (_controller, env) => {
  const workerEnv = env as unknown as RuntimeEnv;
  try {
    const { sent, skipped, failed } = await sweepAndSend(createDb(workerEnv.DB), workerEnv);
    console.log({ what: "compliance_sweep_done", sent, skipped, failed });
  } catch (error) {
    console.error({ what: "compliance_sweep_failed", error });
    throw error;
  }
});
