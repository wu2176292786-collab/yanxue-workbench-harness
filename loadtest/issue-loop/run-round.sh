#!/usr/bin/env bash
# issue-loop 一轮回归：干净环境 → 全部场景 → 汇总报告。
#
# 用法：
#   bash loadtest/issue-loop/run-round.sh            # 跑一轮
#   KEEP=1 bash loadtest/issue-loop/run-round.sh     # 保留容器与卷便于排查
#   bash loadtest/issue-loop/run-round.sh 3          # 第 3 轮（报告文件名带轮次）
#
# 判过标准：全部场景 ok=true 且单元/补丁测试全绿。任一失败 → 退出码 1，
# 按 README 的「失败 → 修复 → 下一轮」流程回到修复。
#
# 不连接任何真实模型 / 真实生图 / 生产环境，不产生费用。
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE_FILE="$REPO/loadtest/issue-loop/docker-compose.issue-loop.yml"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-yx-issue-loop}"
export YX_INSTANCE_PORT="${YX_INSTANCE_PORT:-3185}"
export YX_STUDY_PORT="${YX_STUDY_PORT:-8897}"
ROUND="${1:-1}"
OUT="$REPO/loadtest/issue-loop/out/round-$ROUND"
KEEP="${KEEP:-0}"
SKIP_UNIT="${SKIP_UNIT:-0}"

mkdir -p "$OUT"

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

cleanup() {
  if [ "$KEEP" = "1" ]; then
    echo "== KEEP=1：保留容器与数据卷"
  else
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "== [round $ROUND] 单元与补丁测试"
UNIT_OK=1
if [ "$SKIP_UNIT" != "1" ]; then
  (
    cd "$REPO/deploy/images/harness" && node --test patch-session-reopen.test.mjs patch-tool-output.test.mjs plain-gateway-error.test.mjs patch-composer-guard.test.mjs 2>&1 | grep -E "^ℹ (pass|fail)" | tail -2
    cd "$REPO/plugins/study-material-design" && npm test 2>&1 | grep -E "^ℹ (pass|fail)" | tail -2
    cd "$REPO/plugins/study-manual" && node --experimental-transform-types --test tests/*.test.ts 2>&1 | grep -E "^ℹ (pass|fail)" | tail -2
    cd "$REPO/plugins/study-execution-canvas" && npm test 2>&1 | grep -E "^ℹ (pass|fail)" | tail -2 || true
    cd "$REPO/plugins/study-trip-workflow" && npm test 2>&1 | grep -E "^ℹ (pass|fail)" | tail -2
    cd "$REPO/study-mock/server" && node --test --test-concurrency=1 test/assets.test.mjs 2>&1 | grep -E "^ℹ (pass|fail)" | tail -2
  ) | tee "$OUT/unit.log" || UNIT_OK=0
  if grep -q "^ℹ fail [1-9]" "$OUT/unit.log" 2>/dev/null; then UNIT_OK=0; fi
  # node prints "ℹ fail N" per suite — any N>0 fails the gate
  if grep -E "^ℹ fail [1-9]" "$OUT/unit.log" >/dev/null 2>&1; then UNIT_OK=0; fi
else
  echo "（SKIP_UNIT=1 跳过）" | tee "$OUT/unit.log"
fi
echo "unit ok=$UNIT_OK"

echo "== [round $ROUND] 重建干净环境"
compose down -v --remove-orphans >/dev/null 2>&1 || true
compose up -d --wait --wait-timeout 300

TOKEN=""
for _ in $(seq 1 30); do
  TOKEN="$(compose exec -T instance cat /data/dsh-home/run/launch-token 2>/dev/null | tr -d '\n')"
  [ -n "$TOKEN" ] && break
  sleep 2
done
[ -n "$TOKEN" ] || { echo "读不到 launch-token" >&2; exit 1; }
URL="http://127.0.0.1:${YX_INSTANCE_PORT}/?token=${TOKEN}"
STUDY="http://127.0.0.1:${YX_STUDY_PORT}"

echo "== [round $ROUND] 场景回归"
SCENARIOS=(s2-banner s3-manual s5-failtest s1-project-switch s4-assets-filter s6-session-reopen s7-studio-generate)
FAILED=()
# s2 必须先跑（产生已登记素材，s4 的 T5 验证依赖它）
for s in "${SCENARIOS[@]}"; do
  echo "-- $s"
  if node "$REPO/loadtest/issue-loop/$s.mjs" --url "$URL" --study "$STUDY" --mock "http://127.0.0.1:${YX_MOCK_PORT:-8899}" --out "$OUT" >"$OUT/$s.log" 2>&1; then
    echo "   ok"
  else
    echo "   FAIL（见 $OUT/$s.log 与 $OUT/$s.json）"
    FAILED+=("$s")
  fi
done

echo "== [round $ROUND] 汇总"
python3 - "$OUT" "$UNIT_OK" ${FAILED[@]+"${FAILED[@]}"} <<'EOF'
import json, sys, glob, os
out, unit_ok = sys.argv[1], sys.argv[2] == '1'
failed = sys.argv[3:]
rows = []
for f in sorted(glob.glob(os.path.join(out, 's*.json'))):
    d = json.load(open(f))
    rows.append((d['scenario'], d.get('ok'), d.get('error', '')))
report = {
    'unitTestsGreen': unit_ok,
    'scenarios': [{'scenario': s, 'ok': bool(ok), **({'error': e} if e else {})} for s, ok, e in rows],
    'failedExplicit': failed,
}
report['ok'] = unit_ok and not failed and all(r['ok'] for r in report['scenarios'])
json.dump(report, open(os.path.join(out, 'round-report.json'), 'w'), ensure_ascii=False, indent=1)
print(json.dumps(report, ensure_ascii=False, indent=1))
sys.exit(0 if report['ok'] else 1)
EOF
RC=$?
echo "== [round $ROUND] 结束：report 在 $OUT/round-report.json"
exit $RC
