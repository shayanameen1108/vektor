# Operations

Cloudflare setup, staging-to-production deploys, Renovate, GPG-encrypted D1 backup/restore, D1 migration recovery, and accepted risks for Vektor.

## Cloudflare setup

| Item                  | Current state                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Account               | **Work** (Workers Paid, `CLOUDFLARE_ACCOUNT_ID` set as GitHub Actions var)                                                                                                                                                     |
| Production Worker     | `vektor` (`vektorhq.co.za`, `www.vektorhq.co.za`; `workers_dev: false`, `preview_urls: false`, `observability: { enabled: true }`)                                                                                             |
| Staging Worker        | `vektor-staging` (`workers_dev: true`, `preview_urls: false`; provisioned under `cloudflare-environments.ts`)                                                                                                                  |
| Production D1         | `vektor-db` (`ebb2cb84-3cc8-40ad-9558-f2cb9e40fc3c`, recorded in `void.lock.json`)                                                                                                                                             |
| Production R2         | `vektor-storage` (recorded in `void.lock.json`)                                                                                                                                                                                |
| Workers AI            | Bound as `AI` (`remote: true` on `staging` and `production` only; omitted on `local` so `vp run ready` runs offline)                                                                                                           |
| Cron                  | `crons/compliance-guardian.ts` (`0 6 * * *` UTC)                                                                                                                                                                               |
| GitHub secrets & vars | `CLOUDFLARE_API_TOKEN` (deploy secret), `CLOUDFLARE_D1_BACKUP_TOKEN` (D1 Edit backup secret), `CLOUDFLARE_ACCOUNT_ID` (var), `CLOUDFLARE_WORKERS_SUBDOMAIN` (staging var), `D1_BACKUP_PUBLIC_KEY` (armored GPG public key var) |

## CI and deploys

[`.github/workflows/check.yml`](../.github/workflows/check.yml) runs `vp run ready` offline (no `CLOUDFLARE_API_TOKEN`) on every pull request and push to `main`.

On a push to `main` or manual `workflow_dispatch` on `main`, after `check` passes:

1. `deploy-staging` deploys `WORKER_TARGET=staging` (`vp run deploy:staging`) to the GitHub `staging` environment (`concurrency: staging`, `cancel-in-progress: false`, tip-of-`main` guard).
2. `deploy-production` runs after `deploy-staging` and waits for required-reviewer approval on the GitHub `production` environment (`concurrency: production`, `cancel-in-progress: false`, tip-of-`main` guard), deploying `WORKER_TARGET=production` (`vp run deploy:production`).

If an older push's deploy or approval arrives after a newer commit has reached `main`, the tip-of-`main` guard skips it so production cannot be rolled backward. Use manual `workflow_dispatch` on `main` to redeploy if needed.

## Dependency updates

The Hosted Mend Renovate GitHub App is configured by [`renovate.json`](../renovate.json) to open weekly grouped pull requests on Mondays (before `04:00 UTC`) with a 3-day `minimumReleaseAge` (`internalChecksFilter: "strict"`), clearing pnpm's 24-hour `minimumReleaseAge: 1440`. Better Auth stays exact-pinned and requires a separate schema migration review before bumping.

## Restore a GPG-encrypted D1 Backup

[`.github/workflows/backup.yml`](../.github/workflows/backup.yml) exports production D1 (`void.lock.json`) every Sunday at `01:29 UTC` and on manual dispatch from `main`, encrypts it with `D1_BACKUP_PUBLIC_KEY`, and uploads `d1-backup-<YYYY-MM-DD>` for 84 days. Plaintext never leaves `mktemp -d` on the runner.

To verify or restore a Backup:

1. Download the artifact from GitHub Actions or run `gh run download <run-id> --name d1-backup-<date>`.
2. Decrypt on a machine holding the private GPG key:
   ```sh
   gpg --output vektor-db.sql --decrypt vektor-db.sql.gpg
   ```
3. Prepare a throwaway or empty target database:
   - **Throwaway verification:** `vp dlx wrangler d1 create vektor-restore-check`
   - **Existing production database:** list schema objects with `vp dlx wrangler d1 execute vektor-db --remote --command "SELECT type, name FROM sqlite_master WHERE type IN ('view', 'table') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"`, drop views first, then drop tables.
4. Import the SQL:
   ```sh
   vp dlx wrangler d1 execute <target-db> --remote --file vektor-db.sql
   ```
5. Delete any throwaway database when finished: `vp dlx wrangler d1 delete vektor-restore-check`.

**Verified restore test record:** _Pending first post-alignment restore drill (run after verifying `d1-backup-<date>` artifact on `main`)._

## Recover from a failed D1 migration

Void prints a D1 Time Travel restore bookmark before applying migrations on deploy. Restore with:

```sh
vp exec void db restore --bookmark <b>
```

Restoring discards writes after the bookmark. Confirm the live Worker matches the restored schema and fix the migration before deploying again.

Note on migration history tables: existing remote `vektor-db` history lives in Wrangler's `d1_migrations` table (`vp run db:migrate:remote`). Do not switch the production database to `_void_migrations` without reconciling existing migration rows first.

## Accepted risks

| Risk                                                                                                                          | Mitigation                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R2 objects (`vektor-storage`: compliance documents, tender PDFs, returnables, EFT proofs) have no off-Cloudflare Backup in v1 | R2 has no native versioning and v1 defers off-site S3 sync. D1 metadata is backed up weekly (GPG-encrypted, 84-day artifacts); upload/replacement paths clean up R2 objects on DB failure, and an R2 incomplete-multipart lifecycle rule (1-day abort) should be enabled in Cloudflare R2 settings. |
| Cloudflare account suspension takes down Worker, D1, and R2                                                                   | Code and migrations live in GitHub; weekly GPG-encrypted D1 exports survive account loss; rebuild Worker via Void and restore D1.                                                                                                                                                                   |
| Unexpected metered usage (R2 > 10 GB or Workers AI neurons)                                                                   | Review R2 storage and Workers AI usage monthly under the Workers Paid plan.                                                                                                                                                                                                                         |
