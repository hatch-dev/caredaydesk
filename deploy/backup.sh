#!/usr/bin/env bash
# Daily backup of CareDayDesk: the database (pg_dump, custom format) and the files (logos and photos in
# server/uploads, encrypted patient documents in server/storage). Keeps KEEP_DAYS days, checks that the dump can be
# read back, and writes status.json for the admin panel's System health page (BACKUP_STATUS_FILE in server/.env).
#
# Run from cron as root, e.g. /etc/cron.d/caredaydesk-backup:
#   30 2 * * * root /var/www/html/caredaydesk/deploy/backup.sh >> /var/log/caredaydesk-backup.log 2>&1
#
# Settings (environment, all optional):
#   APP_DIR      the app's folder                         (default: the folder above this script)
#   BACKUP_DIR   where backups go                          (default: /var/backups/caredaydesk)
#   KEEP_DAYS    days of backups to keep                   (default: 14)
#   OFFSITE_CMD  run after each backup with the two new files as arguments, to copy them off this server,
#                e.g. 'rclone copy --no-traverse "$1" "$2" remote:caredaydesk/'
#
# The documents are encrypted with a key made from APP_SECRET in server/.env. Keep a copy of server/.env somewhere
# safe (not next to the backups): without APP_SECRET the backed-up documents can't be opened.
set -Eeuo pipefail
umask 077

APP_DIR="${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/caredaydesk}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STATUS="$BACKUP_DIR/status.json"
ENV_FILE="$APP_DIR/server/.env"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r'; }
fail() {
  local msg="${1:-backup failed at line ${BASH_LINENO[0]}}"
  printf '{"ok":false,"startedAt":"%s","finishedAt":"%s","error":"%s","keepDays":%s}\n' \
    "$STARTED" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(json_escape "$msg")" "$KEEP_DAYS" > "$STATUS"
  echo "[$(date -u +%FT%TZ)] backup FAILED: $msg" >&2
  exit 1
}
trap 'fail' ERR

env_value() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | sed -E 's/^["'\'']//; s/["'\'']$//'; }
[ -f "$ENV_FILE" ] || fail "no $ENV_FILE"
DATABASE_URL="$(env_value DATABASE_URL)"
[ -n "$DATABASE_URL" ] || fail "DATABASE_URL is not set in $ENV_FILE"
DOCS_DIR="$(env_value DOCUMENTS_DIR || true)"
DOCS_DIR="${DOCS_DIR:-storage/documents}"
case "$DOCS_DIR" in /*) ;; *) DOCS_DIR="$APP_DIR/server/$DOCS_DIR" ;; esac

DB_FILE="$BACKUP_DIR/db-$STAMP.dump"
FILES_FILE="$BACKUP_DIR/files-$STAMP.tar.gz"

# 1. The database, then read it back: a dump pg_restore can't list is no backup.
pg_dump --format=custom --no-owner --no-privileges --file="$DB_FILE.part" "$DATABASE_URL" || fail "pg_dump failed"
pg_restore --list "$DB_FILE.part" > /dev/null || fail "the new dump can't be read"
mv "$DB_FILE.part" "$DB_FILE"

# 2. The files: uploads (logos, photos) and the encrypted documents, whichever exist.
PARTS=()
[ -d "$APP_DIR/server/uploads" ] && PARTS+=("-C" "$APP_DIR/server" "uploads")
[ -d "$DOCS_DIR" ] && PARTS+=("-C" "$(dirname "$DOCS_DIR")" "$(basename "$DOCS_DIR")")
if [ ${#PARTS[@]} -gt 0 ]; then
  tar -czf "$FILES_FILE.part" "${PARTS[@]}" || fail "tar of the files failed"
else
  tar -czf "$FILES_FILE.part" --files-from /dev/null
fi
tar -tzf "$FILES_FILE.part" > /dev/null || fail "the new files archive can't be read"
mv "$FILES_FILE.part" "$FILES_FILE"

# 3. Off this server, if set up.
OFFSITE=null
if [ -n "${OFFSITE_CMD:-}" ]; then
  if bash -c "$OFFSITE_CMD" offsite "$DB_FILE" "$FILES_FILE"; then OFFSITE=true; else OFFSITE=false; fi
fi

# 4. Keep KEEP_DAYS days.
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'files-*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete
find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.part' -mmin +600 -delete

DB_BYTES="$(stat -c %s "$DB_FILE")"
FILES_BYTES="$(stat -c %s "$FILES_FILE")"
printf '{"ok":true,"startedAt":"%s","finishedAt":"%s","database":"%s","files":"%s","dbBytes":%s,"filesBytes":%s,"keepDays":%s,"offsite":%s}\n' \
  "$STARTED" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$DB_FILE")" "$(basename "$FILES_FILE")" "$DB_BYTES" "$FILES_BYTES" "$KEEP_DAYS" "$OFFSITE" > "$STATUS.tmp"
mv "$STATUS.tmp" "$STATUS"
chmod 644 "$STATUS"
echo "[$(date -u +%FT%TZ)] backup ok: $(basename "$DB_FILE") ($DB_BYTES bytes), $(basename "$FILES_FILE") ($FILES_BYTES bytes)"
[ "$OFFSITE" = false ] && { echo "[$(date -u +%FT%TZ)] off-site copy FAILED" >&2; exit 2; }
exit 0
