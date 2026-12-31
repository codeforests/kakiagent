#!/usr/bin/env bash
# Nightly database backup (ADR-028), run by kaki-backup.timer as the kaki user: a pg_dump
# of the kakiagent database, kept for 7 days in /var/backups/kaki and copied to the S3
# backups bucket (BACKUP_BUCKET, 35-day lifecycle) so a lost droplet loses at most a day.
# Restore: pg_restore --clean --if-exists -d "$DATABASE_OWNER_URL" <file>.
set -euo pipefail
: "${DATABASE_OWNER_URL:?}"
dir=/var/backups/kaki
stamp=$(date -u +%Y%m%dT%H%M%SZ)
file="$dir/kakiagent-$stamp.dump"
pg_dump --format=custom --compress=6 --no-owner --dbname="$DATABASE_OWNER_URL" --file="$file.part"
mv "$file.part" "$file"
find "$dir" -name 'kakiagent-*.dump' -mtime +7 -delete
if [ -n "${BACKUP_BUCKET:-}" ]; then
  /opt/kaki/node/bin/node /opt/kaki/current/server/s3-put.mjs "$BACKUP_BUCKET" \
    "db/kakiagent-$stamp.dump" "$file"
fi
echo "backup ok: $file ($(du -h "$file" | cut -f1))"
