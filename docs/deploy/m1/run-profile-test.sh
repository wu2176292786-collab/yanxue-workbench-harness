#!/usr/bin/env bash
# TASK-1.1 本机验收脚本（不碰 3180 / 8896，不调用真实模型）
#
# 前置：
#   - 本机已安装 Playwright（可用 PLAYWRIGHT_MODULE 覆盖）
#   - 研学 mock 后端运行在 127.0.0.1:8896（本脚本只读调用它）
#   - 端口 3191 与 8899 空闲（可用 PORT / GATEWAY_PORT 覆盖）
#
# 做法：
#   1. 在 /tmp 下建隔离 DSH_HOME，把本仓库 deploy/profiles/study-lite 复制进去；
#   2. profile 的 node_modules 复用 harness-poc 的 study profile 副本（同一组依赖）；
#      若不存在则用 pnpm install（需要网络）；
#   3. 启动本地 Anthropic Messages 网关替身；
#   4. 起 dsh（3191），用 Playwright 断言研学前置流程。
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
HARNESS_POC="${HARNESS_POC:-$(cd "$REPO/.." && pwd)/harness-poc}"
PORT="${PORT:-3191}"
GATEWAY_PORT="${GATEWAY_PORT:-8899}"
ROOT="${ROOT:-/tmp/m1-profile-test}"
DSH="$HARNESS_POC/runtime/node_modules/.bin/dsh"
NODE_BIN="$HARNESS_POC/.tools/node-v24.22.3-darwin-arm64/bin"

[ -x "$DSH" ] || { echo "找不到 dsh：$DSH（请设置 HARNESS_POC）"; exit 2; }
lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && { echo "端口 $PORT 已被占用"; exit 2; }
lsof -nP -iTCP:"$GATEWAY_PORT" -sTCP:LISTEN >/dev/null 2>&1 && { echo "端口 $GATEWAY_PORT 已被占用"; exit 2; }

mkdir -p "$ROOT/dsh-home/profiles" "$ROOT/logs"
rm -rf "$ROOT/dsh-home/profiles/study-lite"
cp -a "$REPO/deploy/profiles/study-lite" "$ROOT/dsh-home/profiles/study-lite"

if [ -d "$HARNESS_POC/dsh-home/profiles/study/node_modules" ]; then
  cp -a "$HARNESS_POC/dsh-home/profiles/study/node_modules" "$ROOT/dsh-home/profiles/study-lite/"
else
  echo "未找到现有 node_modules，改用 pnpm install（需要网络）"
  (cd "$ROOT/dsh-home/profiles/study-lite" && pnpm install --prod --no-frozen-lockfile)
fi

# node_modules 内部的 link: 是相对路径：../../../../plugins/<name>
ln -sfn "$HARNESS_POC/plugins" "$ROOT/plugins"

cleanup() {
  [ -n "${DSH_PID:-}" ] && kill "$DSH_PID" >/dev/null 2>&1 || true
  [ -n "${GATEWAY_PID:-}" ] && kill "$GATEWAY_PID" >/dev/null 2>&1 || true
}
trap cleanup EXIT

node "$REPO/docs/deploy/m1/mock-gateway.mjs" "$GATEWAY_PORT" >"$ROOT/logs/gateway.log" 2>&1 &
GATEWAY_PID=$!
sleep 1

PATH="$NODE_BIN:$PATH" \
DSH_HOME="$ROOT/dsh-home" \
YX_GATEWAY_BASE_URL="http://127.0.0.1:${GATEWAY_PORT}" \
MINIMAX_CN_API_KEY=dummy \
YX_IMAGE_GATEWAY_BASE_URL="http://127.0.0.1:${GATEWAY_PORT}/v1" \
DSH_IMAGE_GEN_OPENAI_COMPAT_KEY=dummy \
YX_STUDY_API_BASE="http://127.0.0.1:8896" \
YX_MANUAL_PYTHON="${YX_MANUAL_PYTHON:-$HARNESS_POC/.tools/office-venv/bin/python}" \
YX_MANUAL_HOST_RUNTIME="${YX_MANUAL_HOST_RUNTIME:-$HARNESS_POC/runtime}" \
YX_MANUAL_OUTPUT_DIR="$ROOT/manual" \
DSH_TELEMETRY_DISABLED=1 \
  "$DSH" study-lite --host 127.0.0.1 --port "$PORT" --no-open >"$ROOT/logs/dsh.log" 2>&1 &
DSH_PID=$!

for _ in $(seq 1 60); do
  grep -q "dsh web:" "$ROOT/logs/dsh.log" 2>/dev/null && break
  sleep 1
done
grep -q "dsh web:" "$ROOT/logs/dsh.log" || { echo "dsh 未启动："; tail -30 "$ROOT/logs/dsh.log"; exit 1; }
if grep -q "failed to import" "$ROOT/logs/dsh.log"; then
  echo "插件导入失败："; grep "failed to import" "$ROOT/logs/dsh.log" | head; exit 1
fi

node "$REPO/docs/deploy/m1/chat-flow.mjs" "$ROOT/logs/dsh.log" "$ROOT/logs/chat.png"

echo "profile 验收通过；日志：$ROOT/logs/"
