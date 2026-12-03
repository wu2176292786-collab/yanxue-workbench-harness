#!/usr/bin/env bash
# GW-3: reset every virtual key's spend so `max_budget` behaves as a *natural
# day* quota (00:00 Asia/Shanghai) instead of LiteLLM's rolling budget window.
#
# Run from cron at 00:00 Asia/Shanghai:
#   0 16 * * * /path/to/deploy/gateway/reset-daily-spend.sh >> /tmp/yx-spend-reset.log 2>&1
# (16:00 UTC == 00:00 Asia/Shanghai on the next calendar day.)
#
# Admin-only. The master key is read from the environment or a local .env,
# never from a command-line argument (arguments show up in process listings).
set -euo pipefail

cd "$(dirname "$0")"
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

LITELLM_URL="${LITELLM_URL:-http://127.0.0.1:4001}"
: "${LITELLM_MASTER_KEY:?LITELLM_MASTER_KEY is required}"

code=$(curl -sS -o /tmp/yx-spend-reset.json -w '%{http_code}' \
  -X POST "${LITELLM_URL}/global/spend/reset" \
  -H "Authorization: Bearer ${LITELLM_MASTER_KEY}")

if [ "$code" != "200" ]; then
  echo "$(date -u +%FT%TZ) spend reset failed: HTTP ${code} $(head -c 200 /tmp/yx-spend-reset.json)" >&2
  exit 1
fi

echo "$(date -u +%FT%TZ) spend reset ok"
