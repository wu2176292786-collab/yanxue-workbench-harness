#!/bin/sh
set -eu
cd "$(dirname "$0")"
ROOT=../../..
LOG=${DSH_LOG:-$ROOT/logs/spike-02-dsh.log}
if [ -z "${DSH_TOKEN:-}" ]; then
  DSH_TOKEN=$(sed -n 's/^dsh web: .*token=//p' "$LOG" | head -1)
  export DSH_TOKEN
fi
if [ -z "$DSH_TOKEN" ]; then
  echo "No DSH_TOKEN env var and no token found in $LOG" >&2
  exit 2
fi
exec node ./proxy.mjs
