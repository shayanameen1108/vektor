import serverEntry from "@tanstack/react-start/server-entry";

import { runComplianceGuardian } from "@/lib/compliance-guardian";
import type { RuntimeEnv } from "@/lib/runtime-env";

export default {
  fetch(request: Request) {
    return serverEntry.fetch(request);
  },
  async scheduled(_controller: ScheduledController, env: RuntimeEnv, ctx: ExecutionContext) {
    const run = runComplianceGuardian(env);
    ctx.waitUntil(run);
    await run;
  },
};
