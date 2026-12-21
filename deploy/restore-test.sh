#!/usr/bin/env bash
# Weekly restore test: restores the newest backup into a scratch database, checks it, drops it, and checks the files
# archive. Writes restore-test.json next to status.json for System health. Never touches the live database.
#
# Cron, as root (needs to act as the postgres user to create and drop the scratch database):
#   30 3 * * 0 root /var/www/html/caredaydesk/deploy/restore-test.sh >> /var/log/caredaydesk-backup.log 2>&1
set -Eeuo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/caredaydesk}"
OUT="$BACKUP_DIR/restore-test.json"
SCRATCH="${SCRATCH_DB:-caredaydesk_restore_test}"
AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
PG() { runuser -u postgres -- "$@"; }

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r'; }
fail() {
  local msg="${1:-restore test failed at line ${BASH_LINENO[0]}}"
  PG dropdb --if-exists "$SCRATCH" > /dev/null 2>&1 || true
  printf '{"restoreTestOk":false,"restoreTestAt":"%s","error":"%s"}\n' "$AT" "$(json_escape "$msg")" > "$OUT"
  chmod 644 "$OUT"
  echo "[$(date -u +%FT%TZ)] restore test FAILED: $msg" >&2
  exit 1
}
trap 'fail' ERR

DB_FILE="$(ls -1t "$BACKUP_DIR"/db-*.dump 2> /dev/null | head -n1 || true)"
FILES_FILE="$(ls -1t "$BACKUP_DIR"/files-*.tar.gz 2> /dev/null | head -n1 || true)"
[ -n "$DB_FILE" ] || fail "no database backup in $BACKUP_DIR"

# The database: restore into a fresh scratch database and look inside.
PG dropdb --if-exists "$SCRATCH"
PG createdb "$SCRATCH"
# pg_restore reads the file as postgres: hand it over on stdin, so the backup folder can stay root-only.
PG pg_restore --no-owner --no-privileges --exit-on-error --dbname="$SCRATCH" < "$DB_FILE" || fail "pg_restore of $(basename "$DB_FILE") failed"
TABLES="$(PG psql -XAtq -d "$SCRATCH" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")"
MIGRATION="$(PG psql -XAtq -d "$SCRATCH" -c "SELECT max(name) FROM schema_migrations" 2> /dev/null || echo '')"
CLINICS="$(PG psql -XAtq -d "$SCRATCH" -c "SELECT count(*) FROM clinics")"
PATIENTS="$(PG psql -XAtq -d "$SCRATCH" -c "SELECT count(*) FROM patients")"
DOCUMENTS="$(PG psql -XAtq -d "$SCRATCH" -c "SELECT count(*) FROM patient_documents" 2> /dev/null || echo 0)"
PG dropdb "$SCRATCH"
[ "$TABLES" -gt 20 ] || fail "the restored database has only $TABLES tables"

# The files: the archive lists, and holds a file for every document in the restored database.
FILE_DOCS=0
if [ -n "$FILES_FILE" ]; then
  FILE_DOCS="$(tar -tzf "$FILES_FILE" | grep -c '\.bin$' || true)"
fi
[ "$FILE_DOCS" -ge "$DOCUMENTS" ] || fail "the files archive has $FILE_DOCS documents, the database $DOCUMENTS"

printf '{"restoreTestOk":true,"restoreTestAt":"%s","database":"%s","files":"%s","tables":%s,"lastMigration":"%s","clinics":%s,"patients":%s,"documents":%s}\n' \
  "$AT" "$(basename "$DB_FILE")" "$(basename "${FILES_FILE:-none}")" "$TABLES" "$(json_escape "$MIGRATION")" "$CLINICS" "$PATIENTS" "$DOCUMENTS" > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
chmod 644 "$OUT"
echo "[$(date -u +%FT%TZ)] restore test ok: $(basename "$DB_FILE"), $TABLES tables, $CLINICS clinics, $PATIENTS patients, $DOCUMENTS documents"
