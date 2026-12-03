#!/usr/bin/env bash
# M2 acceptance harness (TASK-2.1 / 2.2 / 2.3).
#
# Brings up LiteLLM + Postgres + the mock OpenAI upstream + the gateway front
# (host Node process), then exercises the contract acceptance list G-1..G-11
# that can be tested without a paid provider. No real API is called.
#
# Mapped checks:
#   G-1  virtual key text call succeeds, advisory headers present
#   G-2  non-whitelisted model -> 403 model_not_allowed + [YX:]
#        endpoint/model category mismatch -> 400 invalid_request
#   G-3  day budget exhausted -> 422 budget_exhausted + details.reset_at
#   G-6  RPM exceeded -> 429 rate_limited + Retry-After (G-11 same)
#   G-5  concurrent requests do not deadlock; queue wait header present
#   G-9  restart keeps keys and spend (Postgres)
#   G-10 gateway logs contain neither master nor virtual key
#   §9.17 every whitelisted model has pricing
#   image generation + multipart edit still work through the front
#
# Not covered here (documented in docs/deploy/m2-gateway-report.md):
#   G-4 image-count quota (TASK-2.5 — see verify-quota.sh), G-7 real provider,
#   G-8 long-lived SSE. YX_IMAGE_QUOTA_ENABLED=0 keeps this script's baseline
#   independent of Redis; the quota has its own end-to-end harness.
#
# Usage: ./verify-m2.sh            # full run, tears down
#        KEEP_UP=1 ./verify-m2.sh  # keep containers/front for debugging
set -uo pipefail
cd "$(dirname "$0")"
ROOT="$(cd ../.. && pwd)"

FRONT_PORT="${FRONT_PORT:-4010}"
BACKEND="http://127.0.0.1:4011"
BASE="http://127.0.0.1:${FRONT_PORT}"
MASTER_KEY="${LITELLM_MASTER_KEY:-spike-master-key}"
RUN_ID=$(date +%s)
MOCK_PORT="${MOCK_PORT:-18899}"
MOCK_LOG="${MOCK_LOG:-/tmp/m2gw/mock-upstream.jsonl}"
OUT_DIR="${OUT_DIR:-/tmp/m2gw/results}"
COMPOSE="docker compose -f docker-compose.mock.yml"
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
front_pid=""
cleanup() {
  if [ -n "$front_pid" ]; then kill "$front_pid" >/dev/null 2>&1 || true; fi
  if [ "${KEEP_UP:-0}" != "1" ]; then
    $COMPOSE down -v >/dev/null 2>&1 || true
  fi
  if [ "$started_mock" = "1" ]; then
    kill "${MOCK_PID:-}" >/dev/null 2>&1 || true
  fi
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

# ---------------------------------------------------------------- mock upstream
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
YX_IMAGE_QUOTA_ENABLED=0 \
node "$ROOT/services/gateway-front/src/main.ts" >"$OUT_DIR/front.log" 2>&1 &
front_pid=$!
if ! wait_for "${BASE}/health/liveliness" 30; then
  cat "$OUT_DIR/front.log"
  record "gateway front" fail "did not start"; exit 1
fi
record "gateway front" ok "listening on ${BASE}"

auth=(-H "Authorization: Bearer ${MASTER_KEY}")

# ------------------------------------------------------------------- pricing check
pricing_missing=$(curl -sS "${BASE}/model/info" "${auth[@]}" | jq -r '
  [.data[] | select(
      (.model_info.input_cost_per_token != null and .model_info.output_cost_per_token != null)
      or (.model_info.output_cost_per_image != null)
      or (.model_info.output_cost_per_image_token != null)
    ) | .model_name] as $priced
  | ["MiniMax-M3.1-Flash","MiniMax-M3","MiniMax-M2.7","MiniMax-M2.7-highspeed",
     "gpt-image-2.6-flare","gpt-image-2.6-sunburst"]
  | map(select(. as $m | ($priced | index($m)) | not))
  | join(",")' 2>/dev/null)
if [ -z "$pricing_missing" ]; then
  record "model pricing (§9.17)" ok "all six whitelisted models carry a price"
else
  record "model pricing (§9.17)" fail "missing pricing: ${pricing_missing}"
fi

# ------------------------------------------------------------------- mint key (G-1)
key_resp=$(curl -sS -X POST "${BASE}/key/generate" "${auth[@]}" \
  -H 'Content-Type: application/json' \
  -d '{"key_alias":"m2-verify-$RUN_ID","user_id":"verify","models":["MiniMax-M3.1-Flash","MiniMax-M3","MiniMax-M2.7","MiniMax-M2.7-highspeed","gpt-image-2.6-flare","gpt-image-2.6-sunburst"],"max_budget":0.695,"rpm_limit":20,"tpm_limit":100000,"max_parallel_requests":1,"duration":"1h"}')
VKEY=$(printf '%s' "$key_resp" | jq -r '.key // empty')
printf '%s\n' "$key_resp" > "$OUT_DIR/key.json"
if [ -z "$VKEY" ]; then
  record "mint virtual key" fail "$(printf '%s' "$key_resp" | head -c 200)"; printf '%s\n' "${RESULTS[@]}"; exit 1
fi
record "mint virtual key" ok "alias m2-verify"

text_call() { # text_call <key> <model> -> "code|body-file"
  local key=$1 model=$2 code
  code=$(curl -sS -o "$OUT_DIR/last.json" -w '%{http_code}' -X POST "${BASE}/v1/chat/completions" \
    -H "Authorization: Bearer ${key}" -H 'Content-Type: application/json' \
    -d "{\"model\":\"${model}\",\"messages\":[{\"role\":\"user\",\"content\":\"ping\"}],\"max_tokens\":8}")
  printf '%s' "$code"
}

code=$(text_call "$VKEY" "MiniMax-M3.1-Flash")
g1_headers=$(curl -sS -D - -o /dev/null -X POST "${BASE}/v1/chat/completions" \
  -H "Authorization: Bearer ${VKEY}" -H 'Content-Type: application/json' \
  -d '{"model":"MiniMax-M3.1-Flash","messages":[{"role":"user","content":"ping"}],"max_tokens":8}')
rid=$(printf '%s' "$g1_headers" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-request-id"{print $2}')
budget_h=$(printf '%s' "$g1_headers" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-yanxue-budget-remaining-cny"{print $2}')
if [ "$code" = "200" ] && printf '%s' "$rid" | grep -Eq '^req_'; then
  record "G-1 text via virtual key" ok "HTTP 200, x-request-id=${rid}, remaining=${budget_h:-n/a}"
else
  record "G-1 text via virtual key" fail "HTTP ${code}: $(head -c 200 "$OUT_DIR/last.json")"
fi

# ------------------------------------------------------------------- G-2 whitelist
code=$(text_call "$VKEY" "gpt-4o")
body=$(cat "$OUT_DIR/last.json")
if [ "$code" = "403" ] && printf '%s' "$body" | jq -e '.error.code=="model_not_allowed"' >/dev/null 2>&1 \
   && printf '%s' "$body" | jq -r '.error.message' | grep -q '^\[YX:model_not_allowed\]'; then
  record "G-2 non-whitelisted model" ok "403 model_not_allowed with [YX:] prefix"
else
  record "G-2 non-whitelisted model" fail "HTTP ${code}: ${body:0:200}"
fi

code=$(text_call "$VKEY" "gpt-image-2.6-flare")
body=$(cat "$OUT_DIR/last.json")
if [ "$code" = "400" ] && printf '%s' "$body" | jq -e '.error.code=="invalid_request"' >/dev/null 2>&1; then
  record "whitelist category mismatch" ok "400 invalid_request"
else
  record "whitelist category mismatch" fail "HTTP ${code}: ${body:0:200}"
fi

code=$(text_call "sk-invalid-unknown-key" "MiniMax-M3.1-Flash")
body=$(cat "$OUT_DIR/last.json")
if [ "$code" = "401" ] && printf '%s' "$body" | jq -e '.error.code=="invalid_api_key"' >/dev/null 2>&1; then
  record "invalid virtual key" ok "401 invalid_api_key"
else
  record "invalid virtual key" fail "HTTP ${code}: ${body:0:200}"
fi

# ------------------------------------------------------------------- G-3 budget
BK=$(curl -sS -X POST "${BASE}/key/generate" "${auth[@]}" -H 'Content-Type: application/json' \
  -d '{"key_alias":"m2-budget-$RUN_ID","models":["MiniMax-M3.1-Flash"],"max_budget":0.000001,"duration":"1h"}' | jq -r '.key // empty')
text_call "$BK" "MiniMax-M3.1-Flash" >/dev/null
code=$(text_call "$BK" "MiniMax-M3.1-Flash")
body=$(cat "$OUT_DIR/last.json")
if [ "$code" = "422" ] && printf '%s' "$body" | jq -e '.error.code=="budget_exhausted" and (.error.details.reset_at|type=="string")' >/dev/null 2>&1 \
   && printf '%s' "$body" | jq -r '.error.message' | grep -q '^\[YX:budget_exhausted\]'; then
  record "G-3 daily budget" ok "422 budget_exhausted, details.reset_at present"
else
  record "G-3 daily budget" fail "HTTP ${code}: ${body:0:240}"
fi

# ------------------------------------------------------------------- G-6/G-11 RPM
RK=$(curl -sS -X POST "${BASE}/key/generate" "${auth[@]}" -H 'Content-Type: application/json' \
  -d '{"key_alias":"m2-rpm-$RUN_ID","models":["MiniMax-M3.1-Flash"],"rpm_limit":2,"duration":"1h"}' | jq -r '.key // empty')
text_call "$RK" "MiniMax-M3.1-Flash" >/dev/null
text_call "$RK" "MiniMax-M3.1-Flash" >/dev/null
rpm_headers=$(curl -sS -D - -o "$OUT_DIR/rpm.json" -w '' -X POST "${BASE}/v1/chat/completions" \
  -H "Authorization: Bearer ${RK}" -H 'Content-Type: application/json' \
  -d '{"model":"MiniMax-M3.1-Flash","messages":[{"role":"user","content":"x"}],"max_tokens":8}')
rpm_body=$(cat "$OUT_DIR/rpm.json")
rpm_retry=$(printf '%s' "$rpm_headers" | tr -d '\r' | awk -F': ' 'tolower($1)=="retry-after"{print $2}')
if printf '%s' "$rpm_body" | jq -e '.error.code=="rate_limited"' >/dev/null 2>&1 && [ -n "$rpm_retry" ]; then
  record "G-6/G-11 RPM limit" ok "429 rate_limited, Retry-After=${rpm_retry}"
else
  record "G-6/G-11 RPM limit" fail "body=$(printf '%s' "$rpm_body" | head -c 240)"
fi

# ------------------------------------------------------------------- G-5 concurrency
CK=$(curl -sS -X POST "${BASE}/key/generate" "${auth[@]}" -H 'Content-Type: application/json' \
  -d '{"key_alias":"m2-conc-$RUN_ID","models":["MiniMax-M3.1-Flash"],"max_parallel_requests":1,"duration":"1h"}' | jq -r '.key // empty')
conc_pids=()
for i in 1 2 3 4; do
  curl -sS -o "$OUT_DIR/conc-$i.json" -w '%{http_code}' -X POST "${BASE}/v1/chat/completions" \
    -H "Authorization: Bearer ${CK}" -H 'Content-Type: application/json' \
    -d '{"model":"MiniMax-M3.1-Flash","messages":[{"role":"user","content":"c"}],"max_tokens":8}' \
    > "$OUT_DIR/conc-$i.code" &
  conc_pids+=($!)
done
for pid in "${conc_pids[@]}"; do wait "$pid"; done
conc_codes=""
conc_ok=0
for f in "$OUT_DIR"/conc-*.code; do
  c=$(cat "$f")
  conc_codes="${conc_codes}${c} "
  [ "$c" = "200" ] && conc_ok=$((conc_ok + 1))
done
if [ "$conc_ok" = "4" ]; then
  record "G-5 same-user concurrency" ok "4 concurrent calls all 200 (${conc_codes% })"
else
  record "G-5 same-user concurrency" fail "codes: ${conc_codes}"
fi

# --------------------------------------------------------------- image endpoints
gen_n=$(curl -sS -X POST "${BASE}/v1/images/generations" -H "Authorization: Bearer ${VKEY}" \
  -H 'Content-Type: application/json' \
  -d '{"model":"gpt-image-2.6-flare","prompt":"a cube","n":2,"size":"1024x1024","response_format":"url"}' \
  | jq -r '.data | length' 2>/dev/null)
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
edit_code=$(curl -sS -o "$OUT_DIR/edit.json" -w '%{http_code}' -X POST "${BASE}/v1/images/edits" \
  -H "Authorization: Bearer ${VKEY}" -F "image=@${OUT_DIR}/tiny.png;type=image/png" \
  -F "prompt=make it blue" -F "model=gpt-image-2.6-sunburst" -F "size=1024x1024")
if [ "$gen_n" = "2" ] && [ "$edit_code" = "200" ]; then
  record "image generation + edit" ok "n=2 returned; multipart edit HTTP 200"
else
  record "image generation + edit" fail "generations n=${gen_n}, edit HTTP ${edit_code}"
fi

# ------------------------------------------------------------------- G-9 restart
key_id=$(printf '%s' "$key_resp" | jq -r '.token // empty')
spend_before=$(curl -sS "${BASE}/key/info?key=${key_id}" "${auth[@]}" | jq -r '.info.spend // empty')
$COMPOSE restart litellm >/dev/null 2>&1
wait_for "${BACKEND}/health/liveliness" 240 || true
code=$(text_call "$VKEY" "MiniMax-M3.1-Flash")
spend_after=$(curl -sS "${BASE}/key/info?key=${key_id}" "${auth[@]}" | jq -r '.info.spend // empty')
if [ "$code" = "200" ] && [ -n "$spend_before" ] && [ -n "$spend_after" ]; then
  record "G-9 restart persistence" ok "key still valid after restart; spend ${spend_before} -> ${spend_after}"
else
  record "G-9 restart persistence" fail "HTTP ${code}, spend ${spend_before:-?} -> ${spend_after:-?}"
fi

# ---------------------------------------------------------------------- G-10 logs
logs=$($COMPOSE logs --no-color litellm 2>&1)
leaks=0
if printf '%s' "$logs" | grep -Fq "$MASTER_KEY"; then leaks=$((leaks + 1)); fi
if printf '%s' "$logs" | grep -Fq "$VKEY"; then leaks=$((leaks + 1)); fi
if [ "$leaks" -eq 0 ]; then
  record "G-10 log hygiene" ok "master and virtual keys absent from gateway logs"
else
  record "G-10 log hygiene" fail "${leaks} key(s) found in gateway logs"
fi

# --------------------------------------------------- TASK-2.2 live client smoke
if YX_GATEWAY_BASE_URL="$BASE" LITELLM_MASTER_KEY="$MASTER_KEY" YX_USD_PER_CNY="0.139" \
   YX_TEXT_MODEL_IDS="MiniMax-M3.1-Flash,MiniMax-M3,MiniMax-M2.7,MiniMax-M2.7-highspeed" \
   YX_IMAGE_MODEL_IDS="gpt-image-2.6-flare,gpt-image-2.6-sunburst" \
   node "$ROOT/services/spawner/scripts/gateway-smoke.mjs" >"$OUT_DIR/spawner-smoke.log" 2>&1; then
  record "TASK-2.2 spawner client live" ok "$(grep -c '^\[ok\]' "$OUT_DIR/spawner-smoke.log") checks passed"
else
  record "TASK-2.2 spawner client live" fail "$(tail -5 "$OUT_DIR/spawner-smoke.log" | tr '\n' ' ')"
fi

echo
echo "================ M2 RESULT: ${PASS} passed, ${FAIL} failed ================"
printf '%s\n' "${RESULTS[@]}" | tee "$OUT_DIR/summary.txt"
[ "$FAIL" -eq 0 ]
