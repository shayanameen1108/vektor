#!/usr/bin/env bash
# Export Vektor's production D1 database. Plaintext stays in a private temporary directory.
set -euo pipefail

: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
: "${CLOUDFLARE_D1_BACKUP_TOKEN:?Set CLOUDFLARE_D1_BACKUP_TOKEN}"
: "${D1_BACKUP_PUBLIC_KEY:?Set D1_BACKUP_PUBLIC_KEY}"
output=${1:?Usage: backup-d1.sh <encrypted output path>}
database_id=$(jq -er '.resolved.d1_databases | map(select(.binding == "DB"))
  | select(length == 1) | .[0].database_id
  | select(test("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"))' void.lock.json)
url="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/d1/database/$database_id/export"

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
printf '%s\n' "$D1_BACKUP_PUBLIC_KEY" >"$work_dir/recipient.asc"
gpg --no-options --batch --homedir "$work_dir" --show-keys "$work_dir/recipient.asc" >/dev/null

# D1 keeps an export running while the caller polls with the latest bookmark.
body='{"output_format":"polling"}'
while :; do
  response=$(curl --silent --show-error --fail --retry 3 --request POST \
    --header "Authorization: Bearer $CLOUDFLARE_D1_BACKUP_TOKEN" \
    --header 'Content-Type: application/json' --data "$body" "$url")
  if ! jq -e '.success == true and .result.status != "error"' <<<"$response" >/dev/null; then
    echo 'D1 export failed. Check the D1 backup token permissions and database status.' >&2
    exit 1
  fi
  if jq -e '.result.status == "complete"' <<<"$response" >/dev/null; then
    break
  fi
  bookmark=$(jq -er '.result.at_bookmark | select(type == "string" and length > 0)' <<<"$response")
  body=$(jq -nc --arg bookmark "$bookmark" '{output_format: "polling", current_bookmark: $bookmark}')
  sleep 1
done

signed_url=$(jq -er '.result.result.signed_url | select(startswith("https://"))' <<<"$response")
curl --silent --show-error --fail --retry 3 --output "$work_dir/backup.sql" -- "$signed_url"
test -s "$work_dir/backup.sql"
gpg --no-options --batch --homedir "$work_dir" --recipient-file "$work_dir/recipient.asc" \
  --output "$output" --encrypt "$work_dir/backup.sql"
