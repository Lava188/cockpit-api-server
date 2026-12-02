#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${AGE_RECIPIENT:?Set a public age recipient; keep its private identity elsewhere}"
export PGSERVICEFILE=${PGSERVICEFILE:-/etc/cockpit-api-server/pg_service.conf}
directory=${BACKUP_DIRECTORY:-/var/backups/cockpit-api-server}
install -d -m 700 "$directory"
backup="$directory/gateway-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
[[ ! -e $backup ]] || { echo 'Backup already exists' >&2; exit 1; }
# No password or database URL in arguments. No plaintext dump on disk.
pg_dump --dbname=service=gateway_admin --format=custom --no-owner --no-acl | age --recipient "$AGE_RECIPIENT" > "$backup"
cd -- "$directory"
sha256sum -- "$(basename -- "$backup")" > "$backup.sha256"
echo 'Encrypted backup created; copy it off-host and verify restoration.'
