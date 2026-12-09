import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

const testEnv = env as Cloudflare.Env & { TEST_MIGRATIONS?: D1Migration[] };

if (testEnv.TEST_MIGRATIONS) {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
}
