#!/usr/bin/env bash
# TASK-1.2 容器验收脚本（本机 macOS arm64）
#
# 验证内容：
#   1. 只读根文件系统 + tmpfs /tmp 下，容器能启动并通过健康检查；
#   2. 运行用户非 root，/data 可写、根文件系统与其他目录不可写；
#   3. 入口脚本从 stdout 捕获 token、遮罩日志，并写入 /data/dsh-home/run/launch-token；
#   4. 通过发布到 127.0.0.1:3181 的端口，用本地网关替身 + 研学后端替身跑通研学前置流程。
#
# 不触碰 3180 / 8896；不调用任何真实模型或生图。
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
IMAGE="${IMAGE:-yx-harness:m1}"
NAME="${NAME:-yx-m1-container-test}"
PORT="${PORT:-3181}"
GATEWAY_PORT="${GATEWAY_PORT:-8901}"
STUDY_PORT="${STUDY_PORT:-8902}"
OUT="${OUT:-/tmp/m1-test}"

mkdir -p "$OUT"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm yx-m1-test-data >/dev/null 2>&1 || true
  [ -n "${GATEWAY_PID:-}" ] && kill "$GATEWAY_PID" >/dev/null 2>&1 || true
  [ -n "${STUDY_PID:-}" ] && kill "$STUDY_PID" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== 启动本地网关替身与研学后端替身（仅监听本机回环与容器可达地址）"
MOCK_GATEWAY_HOST=0.0.0.0 node "$REPO/docs/deploy/m1/mock-gateway.mjs" "$GATEWAY_PORT" >"$OUT/gateway.log" 2>&1 &
GATEWAY_PID=$!
MOCK_STUDY_HOST=0.0.0.0 node "$REPO/docs/deploy/m1/mock-study-api.mjs" "$STUDY_PORT" >"$OUT/study.log" 2>&1 &
STUDY_PID=$!
sleep 1

echo "== 启动容器（只读根文件系统，非 root，/data 命名卷）"
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker volume rm yx-m1-test-data >/dev/null 2>&1 || true
docker run -d --name "$NAME" \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  -v yx-m1-test-data:/data \
  -p "127.0.0.1:${PORT}:3180" \
  -e YX_GATEWAY_VIRTUAL_KEY=local-test-virtual-key \
  -e YX_GATEWAY_BASE_URL="http://host.docker.internal:${GATEWAY_PORT}" \
  -e YX_IMAGE_GATEWAY_BASE_URL="http://host.docker.internal:${GATEWAY_PORT}/v1" \
  -e YX_STUDY_API_BASE="http://host.docker.internal:${STUDY_PORT}" \
  "$IMAGE" >/dev/null

echo "== 等待健康检查通过（最多 120s）"
deadline=$((SECONDS + 120))
status=""
while [ $SECONDS -lt $deadline ]; do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$NAME" 2>/dev/null || echo missing)"
  [ "$status" = "healthy" ] && break
  sleep 2
done
echo "health=$status"
[ "$status" = "healthy" ] || { docker logs "$NAME" | tail -40; exit 1; }

echo "== 非 root 与只读根文件系统验证"
uid="$(docker exec "$NAME" id -u)"
echo "uid=$uid"
[ "$uid" = "10001" ] || { echo "运行用户不是 10001"; exit 1; }
if docker exec "$NAME" sh -c 'touch /opt/harness/.readonly-probe' 2>/dev/null; then
  echo "只读校验失败：/opt 可写"; exit 1
else
  echo "只读校验通过：/opt 不可写"
fi
if docker exec "$NAME" sh -c 'touch /.readonly-probe' 2>/dev/null; then
  echo "只读校验失败：/ 可写"; exit 1
else
  echo "只读校验通过：/ 不可写"
fi
docker exec "$NAME" sh -c 'touch /data/dsh-home/.write-probe && rm /data/dsh-home/.write-probe' \
  && echo "可写校验通过：/data 可写"

echo "== 入口脚本产物验证（token 文件 / 遮罩后的日志）"
docker exec "$NAME" sh -c 'test -s /data/dsh-home/run/launch-token && stat -c "%a %U" /data/dsh-home/run/launch-token'
docker exec "$NAME" sh -c 'test -f /data/dsh-home/run/ready && cat /data/dsh-home/run/ready'
if docker logs "$NAME" 2>&1 | grep -Eq 'dsh web: http[^ ]*token=[0-9a-f]{20,}'; then
  echo "日志遮蔽校验失败：stdout 出现明文 token"; exit 1
else
  echo "日志遮蔽校验通过：stdout 无明文 token"
fi
if docker logs "$NAME" 2>&1 | grep -q "failed to import"; then
  echo "插件导入失败："; docker logs "$NAME" 2>&1 | grep "failed to import" | head -10; exit 1
fi
echo "插件导入校验通过"

echo "== 容器内跑研学前置流程（网关/研学后端均为本地替身）"
TOKEN="$(docker exec "$NAME" cat /data/dsh-home/run/launch-token | tr -d '\n')"
DSH_URL="http://127.0.0.1:${PORT}/?token=${TOKEN}" \
  node "$REPO/docs/deploy/m1/chat-flow.mjs" "" "$OUT/container-chat.png" || {
    echo "对话流程失败"; docker logs "$NAME" | tail -60; exit 1
  }

echo "== 网关替身收到的请求（证明工具调用链路）"
cat "$OUT/gateway.log"
grep -q -- "-> tool_use study_list_templates" "$OUT/gateway.log" || {
  echo "网关未收到 study_list_templates 工具调用"; exit 1
}
grep -q "toolResult=true" "$OUT/gateway.log" || {
  echo "工具结果未回传模型（缺少第二次请求）"; exit 1
}
echo "工具调用校验通过"

echo "== 服务端日志尾部"
docker logs "$NAME" 2>&1 | tail -12

echo "ALL CHECKS PASSED"
