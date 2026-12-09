# Operations

Cloudflare resource inventory, offline CI, isolated PR previews, `staging` → required-reviewer `production` deploys (`cf@1.0.0`), per-Worker secrets, Cloudflare Email Sending, daily `age`-encrypted locked R2 D1 backups with weekly automated off-host restore verification, and D1 Time Travel recovery for `vektor`.

## Cloudflare inventory

Canonical Worker name, custom domains, production D1 UUID, and bucket names live in [`cloudflare.resources.json`](../cloudflare.resources.json) and are consumed by [`cloudflare.config.ts`](../cloudflare.config.ts), [`vite.config.ts`](../vite.config.ts), scripts, CI workflows, and backup scripts.

| Item                | Current state                                                                                                                                                                           |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account             | Supplied via GitHub Actions variable `CLOUDFLARE_ACCOUNT_ID` (never hardcoded in `cloudflare.config.ts`)                                                                                |
| Production Worker   | `vektor` (`workersDev: false`, `previewUrls: false`, custom domains `vektorhq.co.za` and `www.vektorhq.co.za`, daily Compliance Guardian cron `0 6 * * *` UTC)                          |
| Production D1       | Binding `DB` — database `vektor-db`, UUID `ebb2cb84-3cc8-40ad-9558-f2cb9e40fc3c` (canonical in [`cloudflare.resources.json`](../cloudflare.resources.json))                             |
| Production R2       | Binding `STORAGE` — bucket `vektor-storage` (configure a 1-day lifecycle rule to abort incomplete multipart uploads)                                                                    |
| Workers AI          | Binding `AI` — scoped strictly to deployed targets (`production`, `staging`, `preview`); omitted in local/test builds so offline checks need zero Cloudflare credentials                |
| Transactional Email | Binding `SEND_EMAIL` — Cloudflare Email Sending (`bindings.sendEmail()`) sending from `no-reply@mail.vektorhq.co.za` with `replyTo` `support@vektorhq.co.za`                            |
| Staging resources   | Worker `vektor-staging` (`workersDev: true`, no cron), dedicated staging D1 (`CLOUDFLARE_STAGING_D1_ID`), staging R2 (`CLOUDFLARE_STAGING_R2_BUCKET`, default `vektor-staging-storage`) |
| Preview resources   | Dedicated preview D1 (`CLOUDFLARE_PREVIEW_D1_ID`) and preview R2 (`CLOUDFLARE_PREVIEW_R2_BUCKET`, default `vektor-preview-storage`), no cron                                            |
| API tokens          | Deploy token (`CLOUDFLARE_API_TOKEN`) · Least-privilege D1 Export token (`CLOUDFLARE_D1_BACKUP_TOKEN`, D1 Edit only)                                                                    |

Both [`cloudflare.config.ts`](../cloudflare.config.ts) and [`.github/workflows/check.yml`](../.github/workflows/check.yml) enforce hard isolation guards: preview and staging jobs refuse to run migrations or deploy if their D1 UUID or R2 bucket matches production.

## Transactional email (Cloudflare Email Sending)

All transactional emails (Compliance Guardian expiry reminders, test alerts, EFT payment confirmations/rejections, and Better Auth password resets) flow through [`src/lib/email.ts`](../src/lib/email.ts):

- **Production / staging / preview:** Uses the native Worker `SEND_EMAIL` binding (`env.SEND_EMAIL.send(...)`).
- **Sending subdomain isolation:** Onboard `mail.vektorhq.co.za` in Cloudflare Email Sending so DNS records (`cf-bounce.mail.vektorhq.co.za`, `cf-bounce._domainkey.mail.vektorhq.co.za`, `_dmarc.mail.vektorhq.co.za`) leave root apex `vektorhq.co.za` MX/SPF/DKIM/DMARC records untouched.
- **Reply handling:** Every message sets `replyTo` to `SUPPORT_EMAIL` (default `support@vektorhq.co.za`) so customer replies route to the apex support inbox instead of bouncing on `mail.vektorhq.co.za`.
- **Local / offline tests:** When `ENVIRONMENT="local"`, emails capture into the in-memory mailbox (`GET /api/dev/mail`) without touching `SEND_EMAIL`.
- **Cutover checklist:** Verify real inbox delivery from `mail.vektorhq.co.za` (DMARC/DKIM pass and reply-to routing) before deleting legacy Resend credentials (`RESEND_API_KEY`) from Cloudflare Worker secrets.

## CI, PR previews, staging, and production deploys

[`.github/workflows/check.yml`](../.github/workflows/check.yml) runs with top-level `permissions: { contents: read }`, `persist-credentials: false`, and `voidzero-dev/setup-vp@v1.22.0` on every push to `main`, pull request, and manual `workflow_dispatch`:

1. **`check` (100% offline, zero Cloudflare tokens):**
   - Runs `vp run ready` (`cf workers types`, `vp check`, `check:tokens`, `vp test run` covering both Node unit tests and `@cloudflare/vitest-plugin@1.11.1` Miniflare Worker tests, `vp build`, and `cf deploy --prebuilt --dry-run`).
   - Applies local D1 migrations (`CI=true vp run db:migrate:local`).
   - Verifies preview and staging builds + `--dry-run` deploys offline.
   - Runs offline Playwright smoke and light/dark/320px axe checks (`vp run test:smoke`) against `vp run build:local` (`ENVIRONMENT=local vp build`, omitting remote Workers AI).
2. **`preview` (non-fork pull requests only, `environment: preview`):**
   - Asserts `CLOUDFLARE_PREVIEW_D1_ID != productionD1Id` and `CLOUDFLARE_PREVIEW_R2_BUCKET != productionR2Bucket` **before** running any migration.
   - Applies Drizzle SQL migrations in `db/migrations/` to `CLOUDFLARE_PREVIEW_D1_ID`.
   - Builds preview output (`vp run build:preview`, setting `CLOUDFLARE_PREVIEW_BUILD=true` per `cloudflare/cf#532`).
   - Deploys isolated PR preview via `pnpm cf previews deploy --prebuilt --preview-name pr-<number>` (optionally passing `--secrets-file` from `PREVIEW_SECRETS_JSON`).
   - Better Auth `1.7.30` dynamically allows `*-vektor.*.workers.dev` preview hosts via `baseURL.allowedHosts` and `trustedOrigins`.
   - On PR close, [`.github/workflows/preview-cleanup.yml`](../.github/workflows/preview-cleanup.yml) removes the matching preview via `pnpm cf previews delete pr-<number> --worker vektor --force` (explicit `--worker` per `cloudflare/cf#948`, tolerating 404s).
3. **`staging` (`main` push or `workflow_dispatch` on `main` tip, serialized `concurrency: staging`, `environment: staging`):**
   - Verifies `$GITHUB_SHA` matches tip of `main` via `gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha`.
   - Asserts staging D1/R2 IDs differ from production before migrating.
   - Builds staging output (`vp run build:staging`), captures a D1 Time Travel bookmark, applies migrations, deploys via `pnpm cf deploy --prebuilt --mode staging --force`, and verifies `GET /` when `STAGING_URL` is configured.
4. **`deploy` (after `check` + `staging`, gated behind GitHub required reviewers on `environment: production`, serialized `concurrency: production`):**
   - Re-verifies `$GITHUB_SHA` matches tip of `main`.
   - Resolves `productionD1Id` from `cloudflare.resources.json`.
   - Builds production output (`vp build`), captures a pre-migration D1 Time Travel bookmark into the job summary, applies backward-compatible migrations via `pnpm cf d1 migrations apply <UUID> --dir ./db/migrations` (preserving live `d1_migrations` history), deploys via `pnpm cf deploy --prebuilt --force`, and verifies live `GET https://vektorhq.co.za/`.

## Secrets management

Production secrets live in GA per-Worker Cloudflare secrets via `cf workers secrets` (never committed to Git or `cloudflare.config.ts`):

```sh
# Set or rotate a single secret interactively
pnpm cf workers secrets update <SECRET_NAME> --worker vektor

# Non-interactive / scripted update
printf '%s' "$SECRET_VALUE" | pnpm cf workers secrets update <SECRET_NAME> --worker vektor --type secret_text

# Bulk update from a local JSON file (never commit)
pnpm cf workers secrets bulk-edit --worker vektor --file ./secrets.json
```

### Worker secret inventory (keys only — never store values in Git)

| Key                           | Required | Purpose & rotation notes                                                                                       |
| ----------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`          | Yes      | Primary session signing key (≥32 random chars). Keep during rotation while migrating to `BETTER_AUTH_SECRETS`. |
| `BETTER_AUTH_SECRETS`         | Optional | Versioned rotation string `<v2>:<new>,<v1>:<old>` supported natively by Better Auth `1.7.30`.                  |
| `BETTER_AUTH_URL`             | Yes      | Canonical public origin (`https://vektorhq.co.za` in production; staging `workers.dev` URL on staging).        |
| `BETTER_AUTH_ALLOWED_HOSTS`   | Optional | Comma-separated extra hostnames/URLs appended to Better Auth `baseURL.allowedHosts`.                           |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Optional | Comma-separated extra origins appended to Better Auth `trustedOrigins` (expanded with `www` counterparts).     |
| `APP_URL`                     | Yes      | Public origin used in email links and referral share URLs.                                                     |
| `GOOGLE_CLIENT_ID`            | Yes      | Google OAuth web client ID.                                                                                    |
| `GOOGLE_CLIENT_SECRET`        | Yes      | Google OAuth web client secret.                                                                                |
| `SENDER_EMAIL` / `EMAIL_FROM` | Optional | Verified Cloudflare Email Sending address (default `no-reply@mail.vektorhq.co.za`).                            |
| `SENDER_NAME`                 | Optional | Sender display name (default `Vektor`).                                                                        |
| `SUPPORT_EMAIL`               | Optional | Apex `replyTo` support mailbox (default `support@vektorhq.co.za`).                                             |
| `EFT_BANK_NAME`               | Yes      | Bank name shown on EFT billing instructions.                                                                   |
| `EFT_ACCOUNT_HOLDER`          | Yes      | Account holder shown on EFT billing instructions.                                                              |
| `EFT_ACCOUNT_NUMBER`          | Yes      | Account number shown on EFT billing instructions.                                                              |
| `EFT_BRANCH_CODE`             | Yes      | Branch code shown on EFT billing instructions.                                                                 |
| `EFT_ACCOUNT_TYPE`            | Optional | Account type shown on EFT billing instructions (default `Cheque`).                                             |

### Required GitHub Actions settings

- **Repository variables:** `CLOUDFLARE_ACCOUNT_ID`
- **`preview` environment:**
  - Secrets: `CLOUDFLARE_API_TOKEN`, optional `PREVIEW_SECRETS_JSON`
  - Variables: `CLOUDFLARE_PREVIEW_D1_ID`, optional `CLOUDFLARE_PREVIEW_R2_BUCKET`
- **`staging` environment:**
  - Secrets: `CLOUDFLARE_API_TOKEN`
  - Variables: `CLOUDFLARE_STAGING_D1_ID`, optional `CLOUDFLARE_STAGING_R2_BUCKET`, optional `STAGING_URL`
- **`production` environment (required reviewers enabled):**
  - Secrets: `CLOUDFLARE_API_TOKEN`
  - Variables: optional `PRODUCTION_URL` (defaults to `https://vektorhq.co.za`)
- **`backup-write` environment (write-only; no decryption key, no R2 admin key):**
  - Secrets: `CLOUDFLARE_D1_BACKUP_TOKEN` (D1 Edit only), `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY` (`Object Read & Write`), optional `BACKUP_HEARTBEAT_URL`
  - Variables: `BACKUP_AGE_PUBLIC_KEY` (`age1...` or `age1pq1...`), `R2_BACKUP_ENDPOINT`, `R2_BACKUP_BUCKET`
- **`backup-restore-verify` environment (read-only R2 credential + `age` private key):**
  - Secrets: `BACKUP_AGE_PRIVATE_KEY`, `R2_RESTORE_ACCESS_KEY_ID`, `R2_RESTORE_SECRET_ACCESS_KEY` (`Object Read Only`), optional `BACKUP_HEARTBEAT_URL`
  - Variables: `R2_BACKUP_ENDPOINT`, `R2_BACKUP_BUCKET`

## Daily D1 backups, weekly restore checks, and alerting

[`.github/workflows/backup.yml`](../.github/workflows/backup.yml) replaces legacy GPG GitHub-artifact backups with unified `age`-encrypted locked R2 backups:

1. **Daily `backup` (`01:29 UTC` daily and on `workflow_dispatch`, [`.github/scripts/backup-d1.sh`](../.github/scripts/backup-d1.sh)):**
   - Exports production D1 (`ebb2cb84-3cc8-40ad-9558-f2cb9e40fc3c`) via Cloudflare's D1 Export API inside a `0700` `mktemp -d` directory.
   - Encrypts with `age` `v1.4.0` using **only** `BACKUP_AGE_PUBLIC_KEY` and removes plaintext SQL immediately.
   - Uploads `d1/vektor/<YYYY-MM-DDTHH-MM-SSZ>-<uuid>.sql.age` via `rclone` (`no_check_bucket = true`) into the Bucket-Locked R2 backups bucket.
   - Pings `BACKUP_HEARTBEAT_URL` (when configured) to reset the daily dead-man's-switch timer.
2. **Weekly `verify-restore` (`02:29 UTC` every Sunday and on `workflow_dispatch`, [`.github/scripts/verify-d1-restore.sh`](../.github/scripts/verify-d1-restore.sh)):**
   - Runs in the isolated `backup-restore-verify` environment with read-only R2 credentials and `BACKUP_AGE_PRIVATE_KEY`.
   - Downloads the newest `d1/vektor/*.sql.age` object, decrypts with `age --decrypt`, restores into a fresh SQLite DB using `sqlite3 -bail` + `.bail on`, asserts `PRAGMA integrity_check == ok`, and asserts at least `10` non-internal tables exist.
   - Pings `BACKUP_HEARTBEAT_URL` (when configured) on verified restore.

### Manual restore to Cloudflare D1

1. Download the desired `.sql.age` object from the locked R2 bucket using a read-only R2 credential.
2. Decrypt locally with the offline `age` recovery identity:
   ```sh
   age --decrypt --identity ./age-identity.txt --output vektor-db.sql vektor-db.sql.age
   ```
3. Verify locally in SQLite first:
   ```sh
   { printf '.bail on\n'; cat vektor-db.sql; } | sqlite3 -bail /tmp/verify.sqlite \
     && sqlite3 -bail /tmp/verify.sqlite "PRAGMA integrity_check;"
   ```
4. For point-in-time recovery within 30 days, prefer D1 Time Travel (below). For full archival restore, import into a fresh D1 database created via `pnpm cf d1 create vektor-restore-check` and validate row counts before cutover.

**Verified restore test record:** _Pending first post-migration scheduled restore run against the locked R2 bucket on `main`._

## Recover from a failed D1 migration

Every staging and production deploy prints a pre-migration D1 Time Travel bookmark to the GitHub Actions job summary. To restore production D1 to that bookmark:

```sh
pnpm cf d1 time-travel restore "$(jq -er '.productionD1Id' cloudflare.resources.json)" --bookmark <BOOKMARK> --force
```

Restoring discards writes after the bookmark and rewinds `d1_migrations`. Roll back Worker code first if the deployed Worker expects the newer schema, then fix the migration before re-deploying.

Note on migration history: existing live `vektor-db` tracks applied migrations in the standard `d1_migrations` table, which `cf d1 migrations apply <UUID> --dir ./db/migrations` reads and writes compatibly with zero history rewrite.

## Dependency updates

[`renovate.json`](../renovate.json) opens grouped weekly PRs on Mondays before `04:00 UTC` with a 3-day `minimumReleaseAge` (`internalChecksFilter: "strict"`), clearing pnpm's 24-hour `minimumReleaseAge: 1440`. `better-auth` stays exact-pinned and requires a separate schema review before bumping.

## Accepted risks

| Risk                                                                                                                          | Mitigation                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2 objects (`vektor-storage`: compliance documents, tender PDFs, returnables, EFT proofs) have no off-Cloudflare Backup in v1 | Backups cover D1 only; upload/replacement paths clean up R2 objects on DB failure, and a 1-day R2 incomplete-multipart abort lifecycle rule should be enabled on `vektor-storage`.                            |
| R2 Bucket Lock removal by bucket-admin tokens                                                                                 | Strict credential separation: R2 `Admin Read & Write` keys never touch CI or hosts; backup jobs use bucket-scoped `Object Read & Write` + `age` public key only.                                              |
| Cloudflare Email Sending Public Beta dynamic daily quotas                                                                     | All transactional mail sits behind [`src/lib/email.ts`](../src/lib/email.ts) on dedicated `mail.vektorhq.co.za`; monitor bounces/quotas and request a limit increase in Cloudflare dashboard as volume grows. |
| Unexpected metered usage (R2 > 10 GB, D1 rows, or Workers AI neurons)                                                         | Review Workers Paid billing and Workers AI / R2 usage monthly.                                                                                                                                                |
