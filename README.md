# Vektor

South African tender compliance for contractors. Sign up, set up a company profile, keep Tax / COIDA / B-BBEE documents current, analyse a tender PDF, and pay for credits by EFT.

Runs on Cloudflare Workers (`cf@1.0.0` + `cloudflare.config.ts`) with TanStack Start `1.0`, Drizzle ORM `0.45.4` (D1), R2 (`STORAGE`), Workers AI (`AI`), Cloudflare Email Sending (`SEND_EMAIL`), Better Auth `1.7.30`, and shadcn/ui.

Production: [vektorhq.co.za](https://vektorhq.co.za)

Each thing is written down once:

| What                      | Where                                                |
| ------------------------- | ---------------------------------------------------- |
| What the product does     | GitHub Issues, then `docs/adr/`                      |
| The words it uses         | `GLOSSARY.md`                                        |
| How code is judged        | `CODING_STANDARDS.md`                                |
| What agents need          | `AGENTS.md` (`CLAUDE.md` symlink)                    |
| Operations & runbooks     | `docs/operations.md`                                 |
| Bindings and environments | `cloudflare.config.ts` / `cloudflare.resources.json` |
| Local secrets             | `docs/local.env.example` → `.env`                    |
| Colours, radius, and type | `src/styles.css`                                     |
| Prices                    | `src/lib/billing-catalog.ts`                         |

## Setup

[Vite+](https://viteplus.dev) (`vp`) runs development, checks, tests, and builds using Node `26.14.0` (`.node-version`) and pnpm `12.28.0` (`devEngines.packageManager`), with packages pinned in [`pnpm-workspace.yaml`](pnpm-workspace.yaml). `vp install` sets up the pre-commit hook and runs `cf workers types` to generate `.cloudflare/types/index.d.ts`.

```sh
curl -fsSL https://vite.plus | bash   # once per machine
vp install
vp run preflight                      # copies docs/local.env.example -> .env if missing
vp run dev                            # applies local D1 migrations via cf, then http://127.0.0.1:5173
```

Local runs default to `ENVIRONMENT="local"` ([`src/lib/ports.ts`](src/lib/ports.ts)): transactional email lands in an in-memory mailbox (`GET /api/dev/mail`) instead of Cloudflare Email Sending (`SEND_EMAIL`), and tender analysis runs a deterministic local stand-in instead of remote Workers AI (`AI` is omitted in local/test builds so everything runs 100% offline with zero Cloudflare tokens).

`.env` and `.dev.vars` are local development only: never commit them. Production secrets are managed per Worker via `pnpm cf workers secrets` (see [`docs/operations.md`](docs/operations.md#secrets-management)).

## Commands

```sh
vp run ready               # offline CI gate: cf:types, vp check, check:tokens, vp test run, vp build, cf deploy --dry-run
vp check                   # format, lint, and type check (vp check --fix to fix)
vp run check:tokens        # every colour and size is a token from src/styles.css
vp test                    # Vitest unit tests + @cloudflare/vitest-plugin Miniflare Worker tests
vp run test:smoke          # resets local D1, builds local output, runs Playwright smoke + light/dark/320px axe suite
vp run build               # production build (.cloudflare/output/v1/)
vp run build:local         # local preview build (no remote AI binding)
vp run build:preview       # preview build (CLOUDFLARE_PREVIEW_BUILD=true)
vp run build:staging       # staging build (--mode staging)
vp preview                 # serve the local build on http://127.0.0.1:4173
vp run db:migrate:local    # apply db/migrations/ to local D1 via cf d1 migrations apply --local
vp run db:generate         # generate new Drizzle SQL migration in db/migrations/
vp run seed:admin          # promote first local admin (ADMIN_EMAIL / ADMIN_PASSWORD required)
vp run clean               # remove generated artifacts
```

UI uses shadcn/ui (`base-nova`). Add components with the installed CLI:

```sh
vp exec shadcn add button --yes
```

## CI, Previews, Deploys & Backups

- **Offline checks & PR previews ([`.github/workflows/check.yml`](.github/workflows/check.yml)):** Every PR and push to `main` runs `vp run ready`, local D1 migrations, preview/staging build dry-runs, and offline Playwright smoke/axe tests with zero Cloudflare tokens. Non-fork PRs deploy isolated branch previews via `cf previews deploy --prebuilt` against dedicated preview D1/R2 resources and Better Auth dynamic preview host allowlists, cleaned up on PR close by [`.github/workflows/preview-cleanup.yml`](.github/workflows/preview-cleanup.yml).
- **Staging → Production deploys:** Pushes to `main` promote through `staging` (`vektor-staging`) and then wait for required-reviewer approval on `production` (`vektor`), capturing a D1 Time Travel bookmark before running backward-compatible migrations by UUID and deploying with `cf deploy --prebuilt`.
- **Daily encrypted D1 backups ([`.github/workflows/backup.yml`](.github/workflows/backup.yml)):** Production D1 exports daily at `01:29 UTC`, encrypts with `age` (`BACKUP_AGE_PUBLIC_KEY`), and uploads to a credential-separated Bucket-Locked R2 bucket, with weekly Sunday `sqlite3 -bail` off-host restore verification and optional dead-man's-switch heartbeat alerting.

See [`docs/operations.md`](docs/operations.md) for the complete resource inventory, per-Worker secrets list, Email Sending subdomain setup, and recovery procedures.
