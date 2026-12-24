#!/usr/bin/env bash
# Calls one of the API's scheduled jobs. Run from the server's crontab (see deploy/README.md → Scheduled jobs):
#   deploy/cron.sh cleanup | webhooks-retry | security-detect | sync-shipments | analytics-rollup
#   ENV_FILE  the API's environment file, read for CRON_SECRET and PORT (default ~/manushyam-server.env)
#   API_URL   where the API listens (default http://127.0.0.1:$PORT, so the call never leaves the server)
set -euo pipefail
job=${1:?usage: cron.sh <cleanup|webhooks-retry|security-detect|sync-shipments|analytics-rollup>}
case "$job" in cleanup|webhooks-retry|security-detect|sync-shipments|analytics-rollup) ;; *) echo "unknown job: $job" >&2; exit 2 ;; esac
ENV_FILE=${ENV_FILE:-$HOME/manushyam-server.env}
read_env() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
secret=$(read_env CRON_SECRET)
[ -n "$secret" ] || { echo "CRON_SECRET is not set in $ENV_FILE" >&2; exit 1; }
API_URL=${API_URL:-http://127.0.0.1:$(read_env PORT)}
# The secret goes in through a header read from stdin, so it never shows in the process list.
printf 'x-cron-secret: %s\n' "$secret" | curl -fsS --max-time 300 -X POST -H @- "$API_URL/api/cron/$job"
echo " $(date -Is) $job ok"
