#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ -f "$SCRIPT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/.env"
  set +a
fi

DB_USER="${DB_USER:-timetracker}"
DB_NAME="${DB_NAME:-timetracker}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/timetracker}"
KEEP_BACKUPS="${KEEP_BACKUPS:-14}"

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_FILE="$BACKUP_DIR/${DB_NAME}-${TIMESTAMP}.sql.gz"
TMP_FILE="${BACKUP_FILE}.tmp"

cleanup() {
  rm -f "$TMP_FILE"
}
trap cleanup EXIT

echo "[backup] Creating PostgreSQL backup for '$DB_NAME'..."
docker compose exec -T db pg_dump -U "$DB_USER" "$DB_NAME" | gzip > "$TMP_FILE"

if [[ ! -s "$TMP_FILE" ]]; then
  echo "[backup] Error: backup file is empty." >&2
  exit 1
fi

gzip -t "$TMP_FILE"
mv "$TMP_FILE" "$BACKUP_FILE"
echo "[backup] Verified backup written to: $BACKUP_FILE"

# Rotate old backups, keeping the newest KEEP_BACKUPS files.
mapfile -t existing < <(ls -1t "$BACKUP_DIR/${DB_NAME}-"*.sql.gz 2>/dev/null || true)
if (( ${#existing[@]} > KEEP_BACKUPS )); then
  for old_file in "${existing[@]:$KEEP_BACKUPS}"; do
    rm -f "$old_file"
    echo "[backup] Removed old backup: $old_file"
  done
fi
