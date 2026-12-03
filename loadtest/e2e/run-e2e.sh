#!/usr/bin/env bash
# M1 容器内端到端回归（TASK-1.4）
#
# 覆盖 DEPLOY-PLAN 5.2 的验收链路：
#   新建会话 → 物料推荐 / 方案确认 → 物料确认 → mock 生图 → 成果展台审核通过 → 交付
#   并重启容器，确认会话与交付内容仍在。
#
# 全部调用 mock（compose 内的 mock-llm / mock-study），不碰 3180 / 8896，不产生费用。
# 可重复运行：每次先 down -v，从干净数据卷开始；除非 KEEP=1，结束时也会清理。
#
# 用法：
#   bash loadtest/e2e/run-e2e.sh
#   KEEP=1 bash loadtest/e2e/run-e2e.sh          # 保留容器与卷，便于排查
#   YX_INSTANCE_PORT=3183 bash loadtest/e2e/run-e2e.sh
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE_FILE="$REPO/deploy/compose/docker-compose.dev.yml"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-yx-m1-e2e}"
export YX_INSTANCE_PORT="${YX_INSTANCE_PORT:-3182}"
OUT="${OUT:-$REPO/loadtest/e2e/screenshots}"
KEEP="${KEEP:-0}"
INSTANCE="${COMPOSE_PROJECT_NAME}-instance-1"

mkdir -p "$OUT"

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

cleanup() {
  if [ "$KEEP" = "1" ]; then
    echo "== KEEP=1：保留容器与数据卷（项目 ${COMPOSE_PROJECT_NAME}）"
  else
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

wait_healthy() {
  local deadline=$((SECONDS + 240)) status
  while [ $SECONDS -lt $deadline ]; do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$INSTANCE" 2>/dev/null || echo missing)"
    [ "$status" = "healthy" ] && return 0
    sleep 2
  done
  echo "实例未在 240s 内 healthy（最后状态：$status）" >&2
  compose logs --tail=80 instance >&2 || true
  return 1
}

launch_token() {
  compose exec -T instance cat /data/dsh-home/run/launch-token 2>/dev/null | tr -d '\n'
}

echo "== 清理旧环境并启动 compose（${COMPOSE_PROJECT_NAME}，实例端口 ${YX_INSTANCE_PORT}）"
compose down -v --remove-orphans >/dev/null 2>&1 || true
compose up -d --wait --wait-timeout 240

echo "== 只读 / 非 root 快速校验"
uid="$(compose exec -T instance id -u | tr -d '\r')"
[ "$uid" = "10001" ] || { echo "运行用户不是 10001（实际 $uid）" >&2; exit 1; }
if compose exec -T instance sh -c 'touch /opt/harness/.readonly-probe' >/dev/null 2>&1; then
  echo "只读校验失败：/opt 可写" >&2; exit 1
fi

TOKEN="$(launch_token)"
[ -n "$TOKEN" ] || { echo "读不到 launch-token" >&2; exit 1; }
echo "== 主流程"
node "$REPO/loadtest/e2e/flow.mjs" \
  --url "http://127.0.0.1:${YX_INSTANCE_PORT}/?token=${TOKEN}" \
  --phase main --screenshots "$OUT" | tee "$OUT/main.json"

echo "== 重启实例，验证会话恢复"
compose restart instance >/dev/null
wait_healthy
TOKEN2=""
for _ in $(seq 1 30); do
  TOKEN2="$(launch_token)"
  [ -n "$TOKEN2" ] && break
  sleep 1
done
[ -n "$TOKEN2" ] || { echo "重启后读不到 launch-token" >&2; exit 1; }
[ "$TOKEN2" != "$TOKEN" ] || echo "提示：重启后 token 未变化（非预期，但不影响恢复验证）"

node "$REPO/loadtest/e2e/flow.mjs" \
  --url "http://127.0.0.1:${YX_INSTANCE_PORT}/?token=${TOKEN2}" \
  --phase recover --screenshots "$OUT" | tee "$OUT/recover.json"

echo "== 断言浏览器侧没有 4xx/5xx"
node - "$OUT/main.json" "$OUT/recover.json" <<'NODE'
const fs = require('node:fs')
let failed = false
for (const file of process.argv.slice(2)) {
  const result = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!result.ok) { console.error(`${file}: ok=false ${result.error ?? ''}`); failed = true }
  if (result.badResponses?.length) { console.error(`${file}: ${result.badResponses.length} 个 4xx/5xx：\n${result.badResponses.slice(0, 10).join('\n')}`); failed = true }
  if (result.failedRequests?.length) { console.error(`${file}: ${result.failedRequests.length} 个失败请求`); failed = true }
}
process.exit(failed ? 1 : 0)
NODE

echo "== 断言 mock 侧收到完整工具链与生图请求"
MOCK_LOG="$(compose logs --no-color mock-llm)"
for needle in \
  "tool:list-materials" \
  "tool:create-project" \
  "tool:list-templates" \
  "tool:fill-template" \
  "tool:generate-image" \
  "image /v1/images/generations" \
  "text:delivered"
do
  grep -q -- "$needle" <<<"$MOCK_LOG" || { echo "mock-llm 日志缺少：$needle" >&2; echo "$MOCK_LOG" | tail -40 >&2; exit 1; }
done
echo "$MOCK_LOG" | grep -- "tool:\|image /v1" | tail -20

echo "== 断言实例侧没有内部错误"
INSTANCE_LOG="$(compose logs --no-color instance)"
if grep -Eq "EROFS|Internal Server Error|failed to import" <<<"$INSTANCE_LOG"; then
  echo "实例日志出现错误：" >&2
  grep -E "EROFS|Internal Server Error|failed to import" <<<"$INSTANCE_LOG" | head -20 >&2
  exit 1
fi

echo "ALL E2E CHECKS PASSED（截图在 ${OUT}）"
