#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# -eq 1 && ${CONFIRM_DISPOSABLE_RESTORE:-} == yes ]] || { echo 'Usage: CONFIRM_DISPOSABLE_RESTORE=yes AGE_IDENTITY=/secure/key restore-check.sh backup.dump.age' >&2; exit 1; }
: "${AGE_IDENTITY:?Set the path to the protected age identity}"
export PGSERVICEFILE=${PGSERVICEFILE:-/etc/cockpit-api-server/pg_service.conf}
backup=$(realpath -- "$1")
cd -- "$(dirname -- "$backup")"
sha256sum -c -- "$(basename -- "$backup").sha256"
tables=$(psql --dbname=service=gateway_restore -X -A -t -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")
[[ $tables == 0 ]] || { echo 'Restore target is not empty; refusing to change it.' >&2; exit 1; }
age --decrypt --identity "$AGE_IDENTITY" "$backup" | pg_restore --dbname=service=gateway_restore --exit-on-error --single-transaction --no-owner --no-acl
psql --dbname=service=gateway_restore -X -v ON_ERROR_STOP=1 -c 'SELECT count(*) AS clients FROM clients; SELECT count(*) AS keys FROM api_keys; SELECT count(*) AS requests FROM api_requests; SELECT version,checksum FROM schema_migrations ORDER BY version;'
echo 'Restore completed on disposable target. Compare counts/checksums, reapply restricted grants, and verify authenticated usage before sign-off.'
