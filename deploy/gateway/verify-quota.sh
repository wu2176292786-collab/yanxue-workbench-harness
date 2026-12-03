#!/usr/bin/env bash
# TASK-2.5 acceptance harness: image-count quota through the real gateway chain.
#
# Chain under test:
#   curl (dsh-image-gen 0.12.5 request shape) -> gateway-front -> LiteLLM -> mock upstream
#
# Covers:
#   G-4   the 11th image is refused with 422 image_quota_exhausted + [YX:] (D5)
#   §7.3  reserve -> settle by data[] / release on upstream failure / empty data
#         is an upstream error and is not charged (D15)
#   §7.3  n is reserved up front; an order larger than the remainder is refused whole
#   §7.3  idempotency key prevents double counting on a retry
#   §2    the day-scoped Redis key carries the Asia/Shanghai date and expires
#   text  text routes never touch image quota
#
# No real provider is contacted; everything runs against
# docs/deploy/mock-openai-upstream.py. A throwaway Redis container is used, so
# the machine's own Redis is never read or flushed.
#
# Usage: ./verify-quota.sh            # full run, tears down
#        KEEP_UP=1 ./verify-quota.sh  # keep containers/front for debugging
set -uo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"

FRONT_PORT="${FRONT_PORT:-4020}"
REDIS_PORT="${REDIS_PORT:-6389}"
BACKEND="http://127.0.0.1:4011"
BASE="http://127.0.0.1:${FRONT_PORT}"
MASTER_KEY="${LITELLM_MASTER_KEY:-spike-master-key}"
RUN_ID=$(date +%s)
MOCK_PORT="${MOCK_PORT:-18899}"
MOCK_LOG="${MOCK_LOG:-/tmp/m2quota/mock-upstream.jsonl}"
OUT_DIR="${OUT_DIR:-/tmp/m2quota/results}"
COMPOSE="docker compose -f docker-compose.mock.yml"
REDIS_NAME="yx-quota-redis-${REDIS_PORT}"
PY=python3

export NO_PROXY="127.0.0.1,localhost,host.docker.internal"
export no_proxy="$NO_PROXY"
export MOCK_PORT MOCK_LOG
mkdir -p "$OUT_DIR"
: > "$MOCK_LOG"

PASS=0
FAIL=0
RESULTS=()

record() { # record <name> <ok|fail> <detail>
  if [ "$2" = "ok" ]; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); fi
  RESULTS+=("[$2] $1 — $3")
  printf '%s %s — %s\n' "[$2]" "$1" "$3"
}

started_mock=0
started_redis=0
front_pid=""
cleanup() {
  if [ -n "$front_pid" ]; then kill "$front_pid" >/dev/null 2>&1 || true; fi
  if [ "${KEEP_UP:-0}" != "1" ]; then
    $COMPOSE down -v >/dev/null 2>&1 || true
  fi
  if [ "$started_mock" = "1" ]; then kill "${MOCK_PID:-}" >/dev/null 2>&1 || true; fi
  if [ "$started_redis" = "1" ]; then docker rm -f "$REDIS_NAME" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

wait_for() { # wait_for <url> <seconds>
  local url=$1 limit=${2:-60} i=0
  until curl -fsS -o /dev/null --max-time 2 "$url" 2>/dev/null; do
    i=$((i + 1))
    if [ "$i" -ge "$limit" ]; then return 1; fi
    sleep 1
  done
}

redis_cli() { docker exec "$REDIS_NAME" redis-cli "$@"; }

header() { # header <file> <name>
  tr -d '\r' < "$1" | awk -F': ' -v want="$2" 'tolower($1)==want{print $2; exit}'
}

# ----------------------------------------------------------------- mock upstream
if curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:${MOCK_PORT}/health"; then
  echo "mock upstream already running on :${MOCK_PORT}"
else
  echo "starting mock upstream on :${MOCK_PORT}"
  MOCK_PORT="$MOCK_PORT" MOCK_LOG="$MOCK_LOG" $PY "$ROOT/docs/deploy/mock-openai-upstream.py" \
    >"$OUT_DIR/mock.stdout.log" 2>&1 &
  MOCK_PID=$!
  started_mock=1
  wait_for "http://127.0.0.1:${MOCK_PORT}/health" 30 || {
    record "mock upstream" fail "not healthy"; exit 1;
  }
fi

# ------------------------------------------------------------------------ redis
if docker ps --format '{{.Names}}' | grep -qx "$REDIS_NAME"; then
  echo "reusing redis container ${REDIS_NAME}"
else
  echo "starting throwaway redis on 127.0.0.1:${REDIS_PORT}"
  docker run -d --rm --name "$REDIS_NAME" -p "127.0.0.1:${REDIS_PORT}:6379" redis:7-alpine \
    >"$OUT_DIR/redis.run.log" 2>&1 || {
    cat "$OUT_DIR/redis.run.log"; record "redis start" fail "docker run failed"; exit 1;
  }
  started_redis=1
  for _ in $(seq 1 30); do redis_cli ping >/dev/null 2>&1 && break; sleep 1; done
fi
if [ "$(redis_cli ping 2>/dev/null)" != "PONG" ]; then
  record "redis start" fail "no PONG"; exit 1
fi
record "redis" ok "throwaway container on 127.0.0.1:${REDIS_PORT}"

# ---------------------------------------------------------------------- backend
echo "starting litellm + postgres"
$COMPOSE up -d --wait --force-recreate --wait-timeout 240 >"$OUT_DIR/compose-up.log" 2>&1 || {
  tail -40 "$OUT_DIR/compose-up.log"; record "compose up" fail "see log"; exit 1;
}
wait_for "${BACKEND}/health/liveliness" 240 && wait_for "${BACKEND}/health/readiness" 120 || {
  $COMPOSE logs --tail 80 litellm || true
  record "gateway start" fail "litellm unhealthy"; exit 1
}
record "gateway start" ok "litellm on ${BACKEND}"

# ------------------------------------------------------------------- front (host)
YX_FRONT_PORT="$FRONT_PORT" \
YX_LITELLM_URL="$BACKEND" \
LITELLM_MASTER_KEY="$MASTER_KEY" \
YX_TEXT_MODEL_IDS="MiniMax-M3.1-Flash,MiniMax-M3,MiniMax-M2.7,MiniMax-M2.7-highspeed" \
YX_IMAGE_MODEL_IDS="gpt-image-2.6-flare,gpt-image-2.6-sunburst" \
YX_USD_PER_CNY="0.139" \
YX_REDIS_URL="redis://127.0.0.1:${REDIS_PORT}/0" \
YX_IMAGE_DAILY_LIMIT="10" \
YX_IMAGE_MAX_PER_REQUEST="10" \
YX_IMAGE_SETTLE_MAX_BYTES="33554432" \
node "$ROOT/services/gateway-front/src/main.ts" >"$OUT_DIR/front.log" 2>&1 &
front_pid=$!
if ! wait_for "${BASE}/health/liveliness" 30; then
  cat "$OUT_DIR/front.log"
  record "gateway front" fail "did not start"; exit 1
fi
record "gateway front" ok "listening on ${BASE} (quota enabled, 10/day)"

auth=(-H "Authorization: Bearer ${MASTER_KEY}")

mint_key() { # mint_key <alias>
  curl -sS -X POST "${BASE}/key/generate" "${auth[@]}" -H 'Content-Type: application/json' \
    -d "{\"key_alias\":\"$1-${RUN_ID}\",\"user_id\":\"quota-verify\",\"models\":[\"MiniMax-M3.1-Flash\",\"MiniMax-M3\",\"MiniMax-M2.7\",\"MiniMax-M2.7-highspeed\",\"gpt-image-2.6-flare\",\"gpt-image-2.6-sunburst\"],\"max_budget\":0.695,\"rpm_limit\":200,\"tpm_limit\":100000,\"duration\":\"1h\"}" \
    | jq -r '.key // empty'
}

gen() { # gen <key> <prompt> <n> <outprefix> -> echoes HTTP status
  local key=$1 prompt=$2 n=$3 out=$4
  curl -sS -D "${out}.h" -o "${out}.b" -w '%{http_code}' -X POST "${BASE}/v1/images/generations" \
    -H "Authorization: Bearer ${key}" -H 'Content-Type: application/json' \
    -d "{\"model\":\"gpt-image-2.6-flare\",\"prompt\":\"${prompt}\",\"n\":${n},\"size\":\"1024x1024\",\"response_format\":\"url\"}"
}

gen_idem() { # gen_idem <key> <idem> <outprefix>
  local key=$1 idem=$2 out=$3
  curl -sS -D "${out}.h" -o "${out}.b" -w '%{http_code}' -X POST "${BASE}/v1/images/generations" \
    -H "Authorization: Bearer ${key}" -H "Idempotency-Key: ${idem}" -H 'Content-Type: application/json' \
    -d '{"model":"gpt-image-2.6-flare","prompt":"idem","n":1,"size":"1024x1024","response_format":"url"}'
}

K1=$(mint_key quota-basic)
K2=$(mint_key quota-n)
K3=$(mint_key quota-fail)
K4=$(mint_key quota-empty)
K5=$(mint_key quota-edit)
K6=$(mint_key quota-idem)
if [ -z "$K1$K2$K3$K4$K5$K6" ]; then
  record "mint virtual keys" fail "gateway returned no key"; exit 1
fi
record "mint virtual keys" ok "six isolated keys for independent counters"

# --------------------------------------------------------------- G-4: 11th image
basic_ok=0
remaining_chain=""
for i in $(seq 1 10); do
  code=$(gen "$K1" "quota-probe-${i}" 1 "$OUT_DIR/basic-${i}")
  rem=$(header "$OUT_DIR/basic-${i}.h" "x-yanxue-image-remaining")
  remaining_chain="${remaining_chain}${rem:-?} "
  if [ "$code" = "200" ] && [ "$rem" = "$((10 - i))" ]; then basic_ok=$((basic_ok + 1)); fi
done
if [ "$basic_ok" = "10" ]; then
  record "G-4 first 10 images" ok "all 200, remaining ${remaining_chain% }"
else
  record "G-4 first 10 images" fail "${basic_ok}/10 ok, remaining ${remaining_chain}"
fi

code=$(gen "$K1" "quota-eleventh" 1 "$OUT_DIR/basic-11")
body=$(cat "$OUT_DIR/basic-11.b")
errh=$(header "$OUT_DIR/basic-11.h" "x-yanxue-error-code")
if [ "$code" = "422" ] && [ "$errh" = "image_quota_exhausted" ] \
   && printf '%s' "$body" | jq -e '.error.code=="image_quota_exhausted" and (.error.details.remaining==0) and (.error.details.limit==10) and (.error.details.reset_at|type=="string")' >/dev/null 2>&1 \
   && printf '%s' "$body" | jq -r '.error.message' | grep -q '^\[YX:image_quota_exhausted\]'; then
  record "G-4 11th image" ok "422 image_quota_exhausted, [YX:] prefix, remaining=0, reset_at present"
else
  record "G-4 11th image" fail "HTTP ${code}, header=${errh:-none}, body=$(printf '%s' "$body" | head -c 240)"
fi

# ------------------------------------------------------- settle by actual data[]
code=$(gen "$K2" "quota-n-two" 2 "$OUT_DIR/n1")
rem=$(header "$OUT_DIR/n1.h" "x-yanxue-image-remaining")
code2=$(gen "$K2" "quota-n-two-again" 2 "$OUT_DIR/n2")
rem2=$(header "$OUT_DIR/n2.h" "x-yanxue-image-remaining")
code3=$(gen "$K2" "quota-n-six" 6 "$OUT_DIR/n3")
rem3=$(header "$OUT_DIR/n3.h" "x-yanxue-image-remaining")
code4=$(gen "$K2" "quota-n-one-more" 1 "$OUT_DIR/n4")
body4=$(cat "$OUT_DIR/n4.b")
if [ "$code" = "200" ] && [ "$rem" = "8" ] && [ "$code2" = "200" ] && [ "$rem2" = "6" ] \
   && [ "$code3" = "200" ] && [ "$rem3" = "0" ] && [ "$code4" = "422" ] \
   && printf '%s' "$body4" | jq -e '.error.code=="image_quota_exhausted"' >/dev/null 2>&1; then
  record "settle by data[] (n=2+2+6)" ok "remaining 8 -> 6 -> 0, next request 422"
else
  record "settle by data[] (n=2+2+6)" fail "codes ${code}/${code2}/${code3}/${code4}, remaining ${rem}/${rem2}/${rem3}"
fi

# ------------------------------------------------- failure releases reservation
code=$(gen "$K3" "quota-FAIL500" 1 "$OUT_DIR/fail")
failbody=$(cat "$OUT_DIR/fail.b")
fail_ok=0
for i in $(seq 1 10); do
  c=$(gen "$K3" "quota-after-fail-${i}" 1 "$OUT_DIR/fail-${i}")
  [ "$c" = "200" ] && fail_ok=$((fail_ok + 1))
done
last_rem=$(header "$OUT_DIR/fail-10.h" "x-yanxue-image-remaining")
if [ "$code" != "200" ] && [ "$fail_ok" = "10" ] && [ "$last_rem" = "0" ]; then
  record "failure releases reservation" ok "upstream error HTTP ${code}; then 10/10 images ok (remaining 0)"
else
  record "failure releases reservation" fail "error HTTP ${code}; after-failure ok ${fail_ok}/10, remaining ${last_rem:-?}, body=$(printf '%s' "$failbody" | head -c 160)"
fi

# ------------------------------------------------ empty data: error, no charge
code=$(gen "$K4" "quota-EMPTYDATA" 1 "$OUT_DIR/empty")
emptybody=$(cat "$OUT_DIR/empty.b")
empty_code=$(printf '%s' "$emptybody" | jq -r '.error.code // empty' 2>/dev/null)
after=$(gen "$K4" "quota-after-empty" 1 "$OUT_DIR/empty-after")
after_rem=$(header "$OUT_DIR/empty-after.h" "x-yanxue-image-remaining")
if [ "$code" != "200" ] && [ "$after" = "200" ] && [ "$after_rem" = "9" ]; then
  record "empty data not charged (D15)" ok "empty body HTTP ${code} (${empty_code:-native}); next image remaining=9"
else
  record "empty data not charged (D15)" fail "empty HTTP ${code}; next HTTP ${after} remaining ${after_rem:-?}, body=$(printf '%s' "$emptybody" | head -c 200)"
fi

# -------------------------------------------------------------- edits count 1
$PY - "$OUT_DIR/tiny.png" <<'PYEOF'
import struct, sys, zlib
w = h = 1
raw = b"\x00" + b"\xff\x00\x00"
def chunk(t, d):
    return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
png = (b"\x89PNG\r\n\x1a\n"
       + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
       + chunk(b"IDAT", zlib.compress(raw))
       + chunk(b"IEND", b""))
open(sys.argv[1], "wb").write(png)
PYEOF
edit_code=$(curl -sS -D "$OUT_DIR/edit.h" -o "$OUT_DIR/edit.b" -w '%{http_code}' -X POST "${BASE}/v1/images/edits" \
  -H "Authorization: Bearer ${K5}" \
  -F "image=@${OUT_DIR}/tiny.png;type=image/png" \
  -F "prompt=make it blue" -F "model=gpt-image-2.6-sunburst" -F "size=1024x1024")
edit_rem=$(header "$OUT_DIR/edit.h" "x-yanxue-image-remaining")
edit_data=$(jq -r '.data | length' "$OUT_DIR/edit.b" 2>/dev/null)
if [ "$edit_code" = "200" ] && [ "$edit_rem" = "9" ] && [ "$edit_data" = "1" ]; then
  record "image edit counts one" ok "multipart edit HTTP 200, one image, remaining=9"
else
  record "image edit counts one" fail "HTTP ${edit_code}, data=${edit_data:-?}, remaining=${edit_rem:-?}"
fi

# --------------------------------------------------------------- idempotency key
first=$(gen_idem "$K6" "yx-idem-${RUN_ID}" "$OUT_DIR/idem-1")
second=$(gen_idem "$K6" "yx-idem-${RUN_ID}" "$OUT_DIR/idem-2")
second_code=$(jq -r '.error.code // empty' "$OUT_DIR/idem-2.b" 2>/dev/null)
second_state=$(jq -r '.error.details.state // empty' "$OUT_DIR/idem-2.b" 2>/dev/null)
if [ "$first" = "200" ] && [ "$second" = "429" ] && [ "$second_code" = "concurrency_limited" ] \
   && [ "$second_state" = "committed" ]; then
  record "idempotency key" ok "retry rejected (429 duplicate, state=committed); not double charged"
else
  record "idempotency key" fail "first ${first}, retry ${second} ${second_code}/${second_state}"
fi

# ------------------------------------------------------- natural-day Redis keys
day_key=$(date -u -v+8H +%Y-%m-%d 2>/dev/null || date -u -d '+8 hours' +%Y-%m-%d)
keys=$(redis_cli --scan --pattern "yx:imgq:*" 2>/dev/null)
counter_key=$(printf '%s\n' "$keys" | grep -E ':count$' | head -1)
ttl=""
[ -n "$counter_key" ] && ttl=$(redis_cli TTL "$counter_key" 2>/dev/null)
if printf '%s' "$counter_key" | grep -q "yx:imgq:${day_key}:" && [ -n "$ttl" ] && [ "$ttl" -gt 0 ] 2>/dev/null && [ "$ttl" -le 90000 ]; then
  record "natural-day key window" ok "key ${counter_key##*yx:imgq:} has TTL ${ttl}s (Shanghai day ${day_key})"
else
  record "natural-day key window" fail "key=${counter_key:-none}, day=${day_key}, ttl=${ttl:-none}"
fi

# ------------------------------------------------------------ text not counted
text_code=$(curl -sS -o "$OUT_DIR/text.b" -w '%{http_code}' -X POST "${BASE}/v1/chat/completions" \
  -H "Authorization: Bearer ${K1}" -H 'Content-Type: application/json' \
  -d '{"model":"MiniMax-M3.1-Flash","messages":[{"role":"user","content":"ping"}],"max_tokens":8}')
text_rem=$(curl -sS -D - -o /dev/null -X POST "${BASE}/v1/chat/completions" \
  -H "Authorization: Bearer ${K1}" -H 'Content-Type: application/json' \
  -d '{"model":"MiniMax-M3.1-Flash","messages":[{"role":"user","content":"ping"}],"max_tokens":8}' \
  | tr -d '\r' | awk -F': ' 'tolower($1)=="x-yanxue-image-remaining"{print $2}')
if [ "$text_code" = "200" ] && [ -z "$text_rem" ]; then
  record "text skips image quota" ok "text 200 with no image-quota header (K1 already exhausted)"
else
  record "text skips image quota" fail "HTTP ${text_code}, image-remaining=${text_rem:-none}"
fi

# ---------------------------------------------------------------------- results
echo
echo "================ TASK-2.5 QUOTA RESULT: ${PASS} passed, ${FAIL} failed ================"
printf '%s\n' "${RESULTS[@]}" | tee "$OUT_DIR/summary.txt"
echo "artifacts: ${OUT_DIR}  mock log: ${MOCK_LOG}"
[ "$FAIL" -eq 0 ]
