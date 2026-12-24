#!/usr/bin/env bash
# Wrapper for the API's scheduled jobs. Loads CRON_SECRET from BE/.env and posts to the
# cron endpoint named on the command line. Install from the server's crontab (crontab -e):
#
#   */5 * * * *  /var/www/Manushyam/Manushyam/deploy/cron.sh cleanup         >> /var/log/manushyam-cron.log 2>&1
#   */5 * * * *  /var/www/Manushyam/Manushyam/deploy/cron.sh webhooks-retry  >> /var/log/manushyam-cron.log 2>&1
#   */5 * * * *  /var/www/Manushyam/Manushyam/deploy/cron.sh security-detect >> /var/log/manushyam-cron.log 2>&1
#   0 * * * *    /var/www/Manushyam/Manushyam/deploy/cron.sh sync-shipments  >> /var/log/manushyam-cron.log 2>&1
#   15 2 * * *   /var/www/Manushyam/Manushyam/deploy/cron.sh analytics-rollup>> /var/log/manushyam-cron.log 2>&1
set -euo pipefail

job=${1:-}
case "$job" in
  cleanup|webhooks-retry|security-detect|sync-shipments|analytics-rollup) ;;
  *) echo "usage: $0 <cleanup|webhooks-retry|security-detect|sync-shipments|analytics-rollup>" >&2; exit 2 ;;
esac

root=$(cd "$(dirname "$0")/.." && pwd)
env_file="$root/BE/.env"
[ -r "$env_file" ] || { echo "$(date -Is) [$job] cannot read $env_file" >&2; exit 1; }

# Read CRON_SECRET without sourcing the whole env file.
secret=$(awk -F= '/^CRON_SECRET=/ { sub(/^CRON_SECRET=/, ""); print; exit }' "$env_file")
[ -n "$secret" ] || { echo "$(date -Is) [$job] CRON_SECRET is empty in $env_file" >&2; exit 1; }

# PORT defaults to 5002 when not set.
port=$(awk -F= '/^PORT=/ { sub(/^PORT=/, ""); print; exit }' "$env_file")
: "${port:=5002}"

code=$(curl -sS -o /tmp/manushyam-cron-$job.out -w "%{http_code}" \
  -X POST "http://127.0.0.1:$port/api/cron/$job" \
  -H "x-cron-secret: $secret" || echo "000")

if [ "$code" = "200" ]; then
  echo "$(date -Is) [$job] ok $(cat /tmp/manushyam-cron-$job.out)"
else
  echo "$(date -Is) [$job] FAIL http=$code body=$(cat /tmp/manushyam-cron-$job.out)" >&2
  exit 1
fi
