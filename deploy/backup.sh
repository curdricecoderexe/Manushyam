#!/usr/bin/env bash
# Nightly backup of the store database and the uploaded images. Keeps the last 14 days.
# Run from cron, e.g.:  30 2 * * *  /path/to/Manushyam/deploy/backup.sh >> /var/log/manushyam-backup.log 2>&1
#   BACKUP_DIR   where backups go            (default /var/backups/manushyam)
#   UPLOAD_DIR   the API's UPLOAD_DIR folder (default BE/uploads next to this script)
# Copy the backup folder off the server too (another machine or cloud storage): a backup on the same
# disk doesn't survive losing that disk.
set -euo pipefail
cd "$(dirname "$0")"
set -a; . ./mongo.env; set +a
BACKUP_DIR=${BACKUP_DIR:-/var/backups/manushyam}
UPLOAD_DIR=${UPLOAD_DIR:-$(cd .. && pwd)/BE/uploads}
CONTAINER=${CONTAINER:-manushyam-mongo}
stamp=$(date +%Y-%m-%d_%H%M)
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# The password goes in through a config file inside the container, not on the command line.
docker exec -i -e P="$MONGO_INITDB_ROOT_PASSWORD" "$CONTAINER" bash -c 'umask 077; printf "password: \"%s\"\n" "$P" > /tmp/dump.yml'
docker exec "$CONTAINER" mongodump --port 27019 -u "$MONGO_INITDB_ROOT_USERNAME" --config /tmp/dump.yml --authenticationDatabase admin \
  --db "$MONGO_APP_DB" --archive --gzip > "$BACKUP_DIR/db-$stamp.archive.gz"
docker exec "$CONTAINER" rm -f /tmp/dump.yml

if [ -d "$UPLOAD_DIR" ]; then tar -czf "$BACKUP_DIR/uploads-$stamp.tar.gz" -C "$UPLOAD_DIR" .; fi

find "$BACKUP_DIR" -type f -mtime +14 -delete
echo "$(date -Is) backup ok: $BACKUP_DIR/db-$stamp.archive.gz"
# Restore: docker exec -i manushyam-mongo mongorestore --port 27019 -u <root> -p --authenticationDatabase admin --archive --gzip --drop < db-<stamp>.archive.gz
