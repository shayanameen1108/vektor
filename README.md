# Vektor

South African tender compliance for contractors. Sign up, set up a company profile, keep Tax / COIDA / B-BBEE documents current, analyse a tender PDF, and pay for credits by EFT.

Runs on Cloudflare Workers with TanStack Start, Vite+, Void, D1, R2, Better Auth, Drizzle ORM, and shadcn/ui.

Production: [vektorhq.co.za](https://vektorhq.co.za)

Each thing is written down once:

| What                        | Where                                                              |
| --------------------------- | ------------------------------------------------------------------ |
| Workspace standards         | `../STANDARDS.md`                                                  |
| What the product does       | GitHub Issues, then `docs/adr/`                                    |
| The words it uses           | `GLOSSARY.md`                                                      |
| How code is judged          | `CODING_STANDARDS.md`                                              |
| What agents need            | `AGENTS.md` (`CLAUDE.md` symlink)                                  |
| Deploys, backups & recovery | `docs/operations.md`                                               |
| Bindings and environments   | `void.config.ts` / `cloudflare-environments.ts` / `void.lock.json` |
| Secrets                     | `docs/local.env.example` → `.env`                                  |
| Colours, radius, and type   | `src/styles.css`                                                   |
| Prices                      | `src/lib/billing-catalog.ts`                                       |

## Setup

[Vite+](https://viteplus.dev) (`vp`) runs everything: it uses the Node in `.node-version` (`26.14.0`) and the pnpm in `package.json` `devEngines`, and ships Vite, Vitest, Oxlint, and Oxfmt as one set pinned in `pnpm-workspace.yaml` with a 24-hour `minimumReleaseAge`. `vp install` also sets up the pre-commit hook (`vp staged`), and `postinstall` runs `void prepare` for Void codegen. Run Void's own commands through `vp exec void ...`; its docs ship in `node_modules/void/docs/`.

Core toolchain packages (`vite-plus`, `void`, `@tanstack/react-start`, `@tanstack/react-router`) and `better-auth` (`1.7.12`) are exact-pinned; other dependencies use caret ranges kept current via Renovate ([`renovate.json`](renovate.json)). Better Auth upgrades require a separate migration review.

```sh
curl -fsSL https://vite.plus | bash   # once per machine
vp install
vp run dev                            # applies local D1 migrations, then http://127.0.0.1:5173
```

Copy [`docs/local.env.example`](docs/local.env.example) to `.env` if `vp run preflight` has not created it for you (Void only loads `.env`). Its `ENVIRONMENT="local"` keeps local runs off outside services ([`src/lib/ports.ts`](src/lib/ports.ts)): email lands in an in-memory mailbox (`GET /api/dev/mail`) instead of Resend, and tender analysis uses a deterministic stand-in instead of Workers AI (`ai: { remote: true }` is scoped to `staging` and `production` targets only).

`.env` is local development only: never commit it and never upload it. In production, each non-`VITE_*` key in `env.ts` is a Worker secret set with `vp exec void secret put`. Module-scope code (Better Auth, port adapters) reads the native `cloudflare:workers` env because `void/env` requires a request context.

## Commands

```sh
vp run ready               # full offline CI gate (no Cloudflare token required)
vp check                   # format, lint, and type check (vp check --fix to fix)
vp run check:tokens        # every colour and size is a token from src/styles.css
vp test                    # Vitest unit tests
vp run test:tooling        # node:test checks for the repo's own scripts
vp run test:smoke          # resets local D1, builds, then runs Playwright + axe against vp preview
vp build                   # Cloudflare Workers production build
vp preview                 # the production build, locally
vp run deploy:staging      # WORKER_TARGET=staging void deploy --platform cloudflare
vp run deploy:production   # WORKER_TARGET=production void deploy --platform cloudflare
vp run db:migrate:local    # or db:migrate:remote
vp run seed:admin          # first admin (ADMIN_EMAIL / ADMIN_PASSWORD required)
vp run clean               # remove generated output
```

UI uses shadcn/ui (`base-nova`). Add components with the installed CLI:

```sh
vp exec shadcn add button --yes
```

Stock generated components under `src/components/ui/**` and `src/hooks/use-mobile.ts` carry narrow lint exemptions in `vite.config.ts`; all application code and custom hooks (including `src/hooks/use-active-company.ts`) are checked in full.

CI runs `vp run ready` offline on Ubuntu for every pull request and push to `main`. A failed smoke run uploads Playwright traces. [Check workflow](.github/workflows/check.yml)

## Deploy & Backups

GitHub Actions deploys from `main` via `deploy-staging` (automatic) → `deploy-production` (manual approval gate in the GitHub `production` environment), with tip-of-`main` guards and non-cancelling concurrency. Weekly GPG-encrypted production D1 backups run every Sunday and upload `d1-backup-<YYYY-MM-DD>` for 84 days.

See [`docs/operations.md`](docs/operations.md) for Cloudflare inventory, GitHub secrets/variables, D1 GPG decrypt & restore steps, Time Travel recovery (`vp exec void db restore --bookmark`), and accepted risks.

## Production secrets

Set these with `vp exec void secret put` (or the dashboard) before the first deploy. Do not put them in `void.config.ts`.

| Secret                                                                                                 | Purpose                                                    |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                                                                                   | Session signing (≥32 chars)                                |
| `BETTER_AUTH_URL`                                                                                      | Public origin, e.g. `https://vektorhq.co.za`               |
| `APP_URL`                                                                                              | Same public origin (email links, referrals)                |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                                                            | Google OAuth (Cloud Console → Credentials)                 |
| `RESEND_API_KEY`                                                                                       | Transactional email                                        |
| `EMAIL_FROM` or `SENDER_NAME` + `SENDER_EMAIL`                                                         | Default `Vektor <no-reply@vektorhq.co.za>`                 |
| `EFT_BANK_NAME` / `EFT_ACCOUNT_HOLDER` / `EFT_ACCOUNT_NUMBER` / `EFT_BRANCH_CODE` / `EFT_ACCOUNT_TYPE` | Shown on billing (`EFT_ACCOUNT_TYPE` defaults to `Cheque`) |
