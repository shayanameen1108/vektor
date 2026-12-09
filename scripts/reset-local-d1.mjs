// Deterministic e2e runs: wipe local Miniflare D1 state under `.cloudflare/state/v3/d1`
// so every smoke/e2e run starts cleanly from committed migrations in `db/migrations/`.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const resources = JSON.parse(readFileSync(join(root, "cloudflare.resources.json"), "utf8"));
const localD1State = join(root, ".cloudflare", "state", "v3", "d1");

rmSync(localD1State, { recursive: true, force: true });
console.log("[reset-local-d1] wiped local D1 state (.cloudflare/state/v3/d1)");

const cf = join(root, "node_modules", ".bin", "cf");
execFileSync(
  cf,
  ["d1", "migrations", "apply", resources.productionD1Id, "--local", "--dir", "./db/migrations"],
  {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, CI: "true", CF_SEND_TELEMETRY: "false" },
  },
);
console.log("[reset-local-d1] applied D1 migrations");
