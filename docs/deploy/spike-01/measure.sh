#!/bin/bash
set -u
Dsh=/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc/runtime/node_modules/.bin/dsh
NODE_BIN=/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc/.tools/node-v24.22.3-darwin-arm64/bin
PORT=3190
run() {
  PROFILE="$1"; TAG="$2"
  LOG="/tmp/spike01/logs/${TAG}.log"
  OLD=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null || true); [ -n "$OLD" ] && kill $OLD 2>/dev/null && sleep 2
  cd /tmp/spike01
  PATH="$NODE_BIN:$PATH" DSH_HOME=/tmp/spike01/dsh-home MOCK_API_KEY=dummy MINIMAX_CN_API_KEY=dummy DSH_TELEMETRY_DISABLED=1 \
    nohup "$Dsh" "$PROFILE" --patch /tmp/spike01/mock-llm.patch.yml --port $PORT --no-open > "$LOG" 2>&1 &
  for i in $(seq 1 60); do lsof -nP -iTCP:$PORT -sTCP:LISTEN -t >/dev/null 2>&1 && break; sleep 1; done
  PID=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t)
  fp() { /usr/bin/vmmap -summary $PID 2>/dev/null | awk -F: '/^Physical footprint:/{gsub(/ /,"",$2);print $2}'; }
  pk() { /usr/bin/vmmap -summary $PID 2>/dev/null | awk -F: '/^Physical footprint \(peak\)/{gsub(/ /,"",$2);print $2}'; }
  rss() { /bin/ps -p $PID -o rss= | tr -d ' '; }
  echo "== $TAG pid=$PID"
  sleep 125
  echo "COLD fp=$(fp) peak=$(pk) rss_kb=$(rss)"
  node /tmp/spike01/chat-tool.mjs "$LOG" "/tmp/spike01/logs/${TAG}-chat.png" '请帮我查看有哪些研学模板可用' > /tmp/spike01/logs/${TAG}-chat.out 2>&1
  echo "CHAT_EXIT=$?"
  sleep 125
  echo "AFTER fp=$(fp) peak=$(pk) rss_kb=$(rss)"
  echo "CHAT_TAIL:"; tail -6 /tmp/spike01/logs/${TAG}-chat.out
  kill $PID 2>/dev/null; sleep 2
  echo "== $TAG stopped; port=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t || echo free)"
}
run study baseline-final
run study-lite lite-final
