#!/usr/bin/env bash
# SPIKE-04 repeatable verification.
#
# Brings up LiteLLM + Postgres (docker-compose.spike.yml), ensures the local
# mock OpenAI upstream is listening, then exercises:
#   1. text chat completion through the MiniMax-compatible mapping
#   2. native /v1/images/generations
#   3. native /v1/images/edits with a mode: image_edit model (multipart)
#   4. virtual key rpm_limit rejection (429)
#   5. virtual key max_budget rejection (422)
#
# No real provider is contacted. Exit code is non-zero if any assertion fails.
#
# Usage: ./verify-spike04.sh            # full run
#        KEEP_UP=1 ./verify-spike04.sh  # leave containers running afterwards
set -uo pipefail
cd "$(dirname "$0")"

BASE="http://127.0.0.1:4001"
MASTER_KEY="${LITELLM_MASTER_KEY:-spike-master-key}"
MOCK_PORT="${MOCK_PORT:-18899}"
MOCK_LOG="${MOCK_LOG:-/tmp/spike04/mock-upstream.jsonl}"
export MOCK_PORT MOCK_LOG
# Local calls must bypass any host HTTP proxy.
export NO_PROXY="127.0.0.1,localhost,host.docker.internal"
export no_proxy="$NO_PROXY"
OUT_DIR="${OUT_DIR:-/tmp/spike04/results}"
COMPOSE="docker compose -f docker-compose.spike.yml"
PY=python3

mkdir -p "$OUT_DIR"
: > "$MOCK_LOG"

PASS=0
FAIL=0
declare -a RESULTS=()

record() { # record <name> <ok|fail> <detail>
  if [ "$2" = "ok" ]; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); fi
  RESULTS+=("[$2] $1 — $3")
  printf '%s %s — %s\n' "[$2]" "$1" "$3"
}

started_mock=0
cleanup() {
  if [ "${KEEP_UP:-0}" != "1" ]; then
    $COMPOSE down -v >/dev/null 2>&1 || true
  fi
  if [ "$started_mock" = "1" ]; then
    kill "$MOCK_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

wait_for() { # wait_for <url> <seconds>
  local url=$1 limit=${2:-60} i=0
  until curl -fsS -o /dev/null --max-time 2 "$url"; do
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
  MOCK_PORT="$MOCK_PORT" MOCK_LOG="$MOCK_LOG" $PY ../../docs/deploy/mock-openai-upstream.py >"$OUT_DIR/mock-upstream.stdout.log" 2>&1 &
  MOCK_PID=$!
  started_mock=1
  if ! wait_for "http://127.0.0.1:${MOCK_PORT}/health" 30; then
    record "mock upstream" fail "did not become healthy on :${MOCK_PORT}"
    printf '\n%s\n' "${RESULTS[@]}"
    exit 1
  fi
fi

# --------------------------------------------------------------------- gateway
echo "starting litellm + postgres"
if ! $COMPOSE up -d --wait --wait-timeout 180 >"$OUT_DIR/compose-up.log" 2>&1; then
  echo "--- compose up log ---"
  cat "$OUT_DIR/compose-up.log"
fi
if ! wait_for "${BASE}/health/liveliness" 300 && ! wait_for "${BASE}/health/readiness" 120; then
  echo "--- litellm logs (tail) ---"
  $COMPOSE logs --tail 120 litellm || true
  record "gateway start" fail "litellm did not become healthy"
  printf '\n%s\n' "${RESULTS[@]}"
  exit 1
fi
record "gateway start" ok "litellm reachable at ${BASE}"

auth=(-H "Authorization: Bearer ${MASTER_KEY}")

# --------------------------------------------------------------- 1. text route
text_body=$(cat <<'JSON'
{"model":"minimax-text","messages":[{"role":"user","content":"ping"}],"max_tokens":16}
JSON
)
text_resp=$(curl -sS -w '\n%{http_code}' -X POST "${BASE}/v1/chat/completions" \
  "${auth[@]}" -H 'Content-Type: application/json' -d "$text_body")
text_code=$(printf '%s' "$text_resp" | tail -n1)
text_json=$(printf '%s' "$text_resp" | sed '$d')
printf '%s\n' "$text_json" > "$OUT_DIR/text.json"
if [ "$text_code" = "200" ] && [ "$(printf '%s' "$text_json" | jq -r '.choices[0].message.content // empty')" = "mock-ok" ]; then
  record "text forwarding" ok "HTTP 200, content=mock-ok via minimax-text"
else
  record "text forwarding" fail "HTTP ${text_code}: $(printf '%s' "$text_json" | head -c 300)"
fi

# ------------------------------------------------- 2. images/generations route
img_body='{"model":"image-generation","prompt":"a red cube","n":2,"size":"1024x1024","response_format":"url"}'
img_resp=$(curl -sS -w '\n%{http_code}' -X POST "${BASE}/v1/images/generations" \
  "${auth[@]}" -H 'Content-Type: application/json' -d "$img_body")
img_code=$(printf '%s' "$img_resp" | tail -n1)
img_json=$(printf '%s' "$img_resp" | sed '$d')
printf '%s\n' "$img_json" > "$OUT_DIR/images-generations.json"
img_n=$(printf '%s' "$img_json" | jq -r '.data | length' 2>/dev/null || echo 0)
if [ "$img_code" = "200" ] && [ "$img_n" = "2" ]; then
  record "images/generations" ok "HTTP 200, 2 images returned"
else
  record "images/generations" fail "HTTP ${img_code}, data=${img_n}: $(printf '%s' "$img_json" | head -c 300)"
fi

# ------------------------------------------------------ 3. images/edits route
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
edit_resp=$(curl -sS -w '\n%{http_code}' -X POST "${BASE}/v1/images/edits" \
  "${auth[@]}" -F "image=@${OUT_DIR}/tiny.png;type=image/png" \
  -F "prompt=make it blue" -F "model=image-edit" -F "size=1024x1024")
edit_code=$(printf '%s' "$edit_resp" | tail -n1)
edit_json=$(printf '%s' "$edit_resp" | sed '$d')
printf '%s\n' "$edit_json" > "$OUT_DIR/images-edits.json"
# LiteLLM normalises the upstream response, so the mock's extra echo field is
# stripped. Prove the multipart reached upstream through the mock request log.
edit_parts=$(grep '"/v1/images/edits"' "$MOCK_LOG" 2>/dev/null | tail -n1 | jq -r '.summary.image_part_count // 0' 2>/dev/null || echo 0)
edit_url=$(printf '%s' "$edit_json" | jq -r '.data[0].url // empty' 2>/dev/null || true)
if [ "$edit_code" = "200" ] && [ "${edit_parts:-0}" -ge 1 ] && [ -n "$edit_url" ]; then
  record "images/edits native route" ok "HTTP 200, multipart reached mock with ${edit_parts} image part(s)"
else
  record "images/edits native route" fail "HTTP ${edit_code}, image parts=${edit_parts}: $(printf '%s' "$edit_json" | head -c 300)"
fi

# ------------------------------------------------------------ 4. rpm_limit
rpm_key_resp=$(curl -sS -X POST "${BASE}/key/generate" "${auth[@]}" \
  -H 'Content-Type: application/json' \
  -d '{"models":["minimax-text"],"rpm_limit":2,"duration":"1h","key_alias":"spike-rpm"}')
rpm_key=$(printf '%s' "$rpm_key_resp" | jq -r '.key // empty')
printf '%s\n' "$rpm_key_resp" > "$OUT_DIR/key-rpm.json"
if [ -z "$rpm_key" ]; then
  record "rpm_limit" fail "key generation failed: $(printf '%s' "$rpm_key_resp" | head -c 300)"
else
  codes=()
  for i in 1 2 3; do
    c=$(curl -sS -o "$OUT_DIR/rpm-$i.json" -w '%{http_code}' -X POST "${BASE}/v1/chat/completions" \
      -H "Authorization: Bearer ${rpm_key}" -H 'Content-Type: application/json' \
      -d '{"model":"minimax-text","messages":[{"role":"user","content":"rpm"}],"max_tokens":8}')
    codes+=("$c")
  done
  if [ "${codes[0]}" = "200" ] && [ "${codes[1]}" = "200" ] && [ "${codes[2]}" = "429" ]; then
    record "rpm_limit" ok "codes ${codes[*]} — 3rd request rejected 429"
  else
    record "rpm_limit" fail "codes ${codes[*]} (expected 200 200 429): $(head -c 200 "$OUT_DIR/rpm-3.json")"
  fi
fi

# --------------------------------------------------------------- 5. max_budget
budget_key_resp=$(curl -sS -X POST "${BASE}/key/generate" "${auth[@]}" \
  -H 'Content-Type: application/json' \
  -d '{"models":["minimax-text"],"max_budget":0.000001,"budget_duration":"1d","duration":"1h","key_alias":"spike-budget"}')
budget_key=$(printf '%s' "$budget_key_resp" | jq -r '.key // empty')
printf '%s\n' "$budget_key_resp" > "$OUT_DIR/key-budget.json"
if [ -z "$budget_key" ]; then
  record "max_budget" fail "key generation failed: $(printf '%s' "$budget_key_resp" | head -c 300)"
else
  b1=$(curl -sS -o "$OUT_DIR/budget-1.json" -w '%{http_code}' -X POST "${BASE}/v1/chat/completions" \
    -H "Authorization: Bearer ${budget_key}" -H 'Content-Type: application/json' \
    -d '{"model":"minimax-text","messages":[{"role":"user","content":"budget"}],"max_tokens":8}')
  b2=$(curl -sS -o "$OUT_DIR/budget-2.json" -w '%{http_code}' -X POST "${BASE}/v1/chat/completions" \
    -H "Authorization: Bearer ${budget_key}" -H 'Content-Type: application/json' \
    -d '{"model":"minimax-text","messages":[{"role":"user","content":"budget"}],"max_tokens":8}')
  b2_type=$(jq -r '.error.type // empty' "$OUT_DIR/budget-2.json" 2>/dev/null || true)
  if [ "$b1" = "200" ] && { [ "$b2" = "429" ] || [ "$b2" = "400" ] || [ "$b2" = "422" ]; } && [ "$b2_type" = "budget_exceeded" ]; then
    record "max_budget" ok "codes ${b1},${b2} — 2nd request rejected: $(jq -r '.error.message // .detail // .' "$OUT_DIR/budget-2.json" 2>/dev/null | head -c 160)"
  else
    record "max_budget" fail "codes ${b1},${b2}: $(head -c 200 "$OUT_DIR/budget-2.json")"
  fi
fi

# ------------------------------------------------------ upstream request log
if grep -q '"/v1/images/edits"' "$MOCK_LOG" && grep -q '"/v1/images/generations"' "$MOCK_LOG"; then
  record "mock upstream log" ok "both image routes observed upstream"
else
  record "mock upstream log" fail "image routes missing from ${MOCK_LOG}"
fi

echo
echo "================ SPIKE-04 RESULT: ${PASS} passed, ${FAIL} failed ================"
printf '%s\n' "${RESULTS[@]}" | tee "$OUT_DIR/summary.txt"
[ "$FAIL" -eq 0 ]
