#!/usr/bin/env bash
# Export Vektor's production D1 database as a GPG-encrypted SQL file.
# Plaintext stays in a private temporary directory removed on exit.
#
# Usage: backup-d1.sh <output dir>   (run from the repo root)
# Env:   CLOUDFLARE_ACCOUNT_ID       Cloudflare account ID
#        CLOUDFLARE_D1_BACKUP_TOKEN  Dedicated D1-Edit-only backup token
#        D1_BACKUP_PUBLIC_KEY        ASCII-armored GPG public key for encrypting exports
# Writes <output dir>/<database name>.sql.gpg and `count=<n>` to $GITHUB_OUTPUT.
# Skips gracefully (count=0, exit 0) if void.lock.json records no production D1 UUID yet.
set -euo pipefail

: "${CLOUDFLARE_ACCOUNT_ID:?Set CLOUDFLARE_ACCOUNT_ID}"
: "${CLOUDFLARE_D1_BACKUP_TOKEN:?Set CLOUDFLARE_D1_BACKUP_TOKEN}"
: "${D1_BACKUP_PUBLIC_KEY:?Set D1_BACKUP_PUBLIC_KEY}"
out_dir=${1:?Usage: backup-d1.sh <output dir>}
api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/d1/database"

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
printf '%s\n' "$D1_BACKUP_PUBLIC_KEY" >"$work_dir/recipient.asc"
gpg --no-options --batch --homedir "$work_dir" --show-keys "$work_dir/recipient.asc" >/dev/null

# cf METHOD URL [JSON BODY]: calls the Cloudflare API and prints the response body.
# Fails with the response body in the log on an HTTP error or `success: false`.
cf() {
  local args=(--silent --show-error --fail-with-body --retry 3 --request "$1"
    --header "Authorization: Bearer $CLOUDFLARE_D1_BACKUP_TOKEN")
  if [ $# -ge 3 ]; then
    args+=(--header "Content-Type: application/json" --data "$3")
  fi
  local response
  if ! response=$(curl "${args[@]}" "$2"); then
    echo "::error::$1 $2 failed: $response" >&2
    return 1
  fi
  if [ "$(jq -r '.success' <<<"$response")" != true ]; then
    echo "::error::$1 $2 failed: $(jq -c '.errors' <<<"$response")" >&2
    return 1
  fi
  printf '%s\n' "$response"
}

databases=
if [ -f void.lock.json ]; then
  databases=$(jq -r '.resolved.d1_databases[]?
    | select((.database_id // "") | test("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"))
    | [.database_id, .database_name] | @tsv' void.lock.json | sort -u)
fi

count=0
if [ -z "$databases" ]; then
  echo "void.lock.json records no production D1 UUID yet, so there is nothing to back up."
else
  mkdir -p "$out_dir"
  while IFS=$'\t' read -r uuid name; do
    [ -n "$uuid" ] || continue
    echo "::group::$name ($uuid)"
    # D1 keeps an export running while the caller polls with the latest bookmark.
    body='{"output_format":"polling"}'
    while :; do
      if ! response=$(cf POST "$api/$uuid/export" "$body"); then
        echo "::error::Couldn't back up $name. Check CLOUDFLARE_D1_BACKUP_TOKEN (D1 Edit) and database status." >&2
        exit 1
      fi
      jq -r '.result.messages[]?' <<<"$response"
      status=$(jq -r '.result.status // empty' <<<"$response")
      case $status in
        complete) break ;;
        error)
          echo "::error::Backup of $name failed: $(jq -r '.result.error' <<<"$response")" >&2
          exit 1
          ;;
      esac
      bookmark=$(jq -r '.result.at_bookmark // empty' <<<"$response")
      if [ -z "$bookmark" ]; then
        echo "::error::Backup of $name: D1 returned no bookmark to poll with: $response" >&2
        exit 1
      fi
      body=$(jq -nc --arg bookmark "$bookmark" '{output_format: "polling", current_bookmark: $bookmark}')
      sleep 1
    done
    # The signed URL carries its own credentials: no token, and never logged.
    signed_url=$(jq -er '.result.result.signed_url | select(startswith("https://"))' <<<"$response")
    plain_file="$work_dir/$name.sql"
    encrypted_file="$out_dir/$name.sql.gpg"
    curl --silent --show-error --fail --retry 3 --output "$plain_file" -- "$signed_url"
    if [ ! -s "$plain_file" ]; then
      echo "::error::Backup of $name produced an empty SQL export." >&2
      exit 1
    fi
    gpg --no-options --batch --yes --homedir "$work_dir" \
      --recipient-file "$work_dir/recipient.asc" \
      --output "$encrypted_file" --encrypt "$plain_file"
    rm -f -- "$plain_file"
    if [ ! -s "$encrypted_file" ]; then
      echo "::error::GPG encryption of $name produced an empty file." >&2
      exit 1
    fi
    echo "Saved $name.sql.gpg ($(wc -c <"$encrypted_file" | tr -d ' ') bytes)"
    echo "::endgroup::"
    count=$((count + 1))
  done <<<"$databases"
fi

echo "Backed up $count database(s)."
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "count=$count" >>"$GITHUB_OUTPUT"
fi
