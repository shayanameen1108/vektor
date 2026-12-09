# Vektor — Agent Instructions

`vektor` is a South African tender compliance application running on Cloudflare Workers (TanStack Start `1.0`, Drizzle ORM `0.45.4` on D1, R2 `STORAGE`, Workers AI `AI`, Better Auth `1.7.30`, Cloudflare Email Sending `SEND_EMAIL`, and shadcn/ui `base-nova`).

## Sources of truth

1. **This file** (`AGENTS.md`, mirrored via `CLAUDE.md`) for hard engineering guardrails.
2. [`CODING_STANDARDS.md`](CODING_STANDARDS.md) for architecture, code-review, and migration judgement calls.
3. [`docs/operations.md`](docs/operations.md) for Cloudflare resource IDs, deploy gates, secrets inventory, Email Sending, and D1 backup/restore runbooks.
4. GitHub Issues (`docs/agents/issue-tracker.md`), [`docs/adr/`](docs/adr/), and [`GLOSSARY.md`](GLOSSARY.md) for product behavior and vocabulary.

## Guardrails

- **Official Cloudflare `cf@1.0.0` toolchain only:** Use `cf` CLI `1.0.0`, typed [`cloudflare.config.ts`](cloudflare.config.ts), [`cloudflare.resources.json`](cloudflare.resources.json), `@cloudflare/vite-plugin@2.0.0`, and `@cloudflare/vitest-plugin@1.11.1`. Never introduce `void` or `wrangler` (`wrangler.jsonc`/`wrangler.toml`).
- **Preserve live production identities & migration history:** Never change production D1 UUID (`ebb2cb84-3cc8-40ad-9558-f2cb9e40fc3c`), R2 bucket (`vektor-storage`), custom domains (`vektorhq.co.za`, `www.vektorhq.co.za`), or existing `db/migrations/` history. Preview and staging builds must never bind production D1 or R2.
- **Transactional email via native `SEND_EMAIL`:** Send all mail through [`src/lib/email.ts`](src/lib/email.ts) using Cloudflare Email Sending (`SEND_EMAIL` binding) from a dedicated sending subdomain (`no-reply@mail.vektorhq.co.za`) with `replyTo` on the apex domain (`support@vektorhq.co.za`). Do not re-add Resend.
- **Better Auth `1.7.30` exact pin:** Keep `better-auth` exact-pinned in [`pnpm-workspace.yaml`](pnpm-workspace.yaml); review auth schema changes before bumping. Preserve host-safe `baseURL.allowedHosts` / `trustedOrigins` and `BETTER_AUTH_SECRETS` rotation support.
- **100% offline checks:** `vp run ready` must pass with zero Cloudflare credentials (`AI` is scoped strictly to deployed targets; local dev/tests/smoke use `ENVIRONMENT="local"` stand-ins).
- **One CLI (`vp`):** Use Vite+ `1.9.0` (`vp`) for check, test, build, and run tasks. Import Vite/Vitest APIs from `vite-plus` / `vite-plus/test`.
- **Approval required:** Never run live deploys, push branches, mutate Cloudflare resources/secrets, or alter live databases without explicit human approval.

## Verification

Before committing any change, run offline:

```sh
vp run ready                                            # cf:types, vp check, check:tokens, vp test run, vp build, cf deploy --dry-run
CI=true vp run db:migrate:local                         # local D1 migrations via cf d1 migrations apply --local
vp run build:preview && pnpm cf previews deploy --prebuilt --dry-run --preview-name ci-dry-run
vp run test:smoke                                       # Playwright smoke + light/dark/320px axe suite (when browser available)
```

## Agent skills

- Issue tracker: GitHub Issues via `gh` ([`docs/agents/issue-tracker.md`](docs/agents/issue-tracker.md)).
- Triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix` ([`docs/agents/triage-labels.md`](docs/agents/triage-labels.md)).
- Domain docs: [`GLOSSARY.md`](GLOSSARY.md) + [`docs/adr/`](docs/adr/) ([`docs/agents/domain.md`](docs/agents/domain.md)).
