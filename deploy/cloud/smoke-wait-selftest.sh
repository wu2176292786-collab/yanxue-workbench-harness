#!/usr/bin/env bash
# smoke-wait-selftest.sh —— smoke.sh 的 spawner 有界就绪等待的离线自测
#（2026-12-22 发布脚本健壮性修复，staging 排练发现 #6）。
#
#   bash deploy/cloud/smoke-wait-selftest.sh
#
# 不连生产、不需要 docker daemon（docker/curl 全部用桩）、零费用。跑真实
# smoke.sh --quick（它自己的代码路径），外部依赖全桩：
#   场景 1（正例，对应排练实证）：spawner 启动窗口内 /healthz 先连续失败、
#     随后就绪——旧版首探即 FAIL 的假失败形态下，新版等待后就绪，冒烟 PASS；
#   场景 2（负控）：/healthz 始终失败——超时后仍 FAIL 并给出最后一次失败原因
#     （「耐心等待」绝不变成「永不失败」），整体退出码非零；
#   场景 3（零等待路径）：一开始就绪——不引入无谓等待，正常 PASS。

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "ok    $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL  $*" >&2; }

# ── 桩 curl ───────────────────────────────────────────────────────────────
# 只服务 /healthz 探针（--quick 模式下 curl 只被就绪等待使用）。
# STUB_CURL_FAIL_TIMES=N：前 N 次调用失败（Connection refused，模拟启动窗口）；
# STUB_CURL_ALWAYS_FAIL=1：永远失败（负控）。失败形态与真实 curl 一致：
# stderr 打印诊断、stdout 空、非零退出（7 = connection refused）。
mkdir -p "$WORK/stubbin"
cat > "$WORK/stubbin/curl" <<'EOF'
#!/usr/bin/env bash
count_file="${STUB_CURL_COUNT_FILE:?need count file}"
count=0
[ -f "$count_file" ] && count=$(cat "$count_file")
count=$((count + 1))
printf '%s' "$count" > "$count_file"
if [ "${STUB_CURL_ALWAYS_FAIL:-0}" = "1" ] || [ "$count" -le "${STUB_CURL_FAIL_TIMES:-0}" ]; then
  printf 'curl: (7) Failed to connect to app.anxinban.art port 19500 after 1 ms: Connection refused\n' >&2
  exit 7
fi
exit 0
EOF
cat > "$WORK/stubbin/docker" <<'EOF'
#!/usr/bin/env bash
# docker exec <env…> <container> node -e <script>：按 script 内容区分
# 网关接线探针与研学后端探针（grep 读尽 EOF，无 SIGPIPE 面）。
if [ "$1" = "exec" ]; then
  script="${*: -1}"
  if grep -q 'key/generate' <<<"$script"; then
    printf 'GW_WIRING_OK\n'
    exit 0
  fi
  if grep -q 'api/materials' <<<"$script"; then
    printf 'STUDY_OK materials=3\n'
    exit 0
  fi
  printf 'stub docker: unrecognized node script\n' >&2
  exit 1
fi
printf 'stub docker: unsupported command %s\n' "$*" >&2
exit 1
EOF
chmod +x "$WORK/stubbin/curl" "$WORK/stubbin/docker"

printf 'LITELLM_MASTER_KEY=sk-stub-not-a-real-key\n' > "$WORK/smoke.env"

run_quick() {
  local name="$1"; shift
  (
    env -i PATH="$WORK/stubbin:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin" HOME="$HOME" \
      YX_SMOKE_BASE_URL="https://stub.invalid:19500" \
      YX_SMOKE_ENV_FILE="$WORK/smoke.env" \
      STUB_CURL_COUNT_FILE="$WORK/curl-count-$name" \
      "$@" \
      bash "$HERE/smoke.sh" --quick > "$WORK/out-$name.log" 2>&1
    echo $? > "$WORK/rc-$name"
  )
}

echo "── 场景 1：spawner 启动窗口（/healthz 先失败 3 次后就绪）"
run_quick warm STUB_CURL_FAIL_TIMES=3 YX_SMOKE_SPAWNER_READY_TIMEOUT=30 YX_SMOKE_SPAWNER_READY_INTERVAL=1
if [ "$(cat "$WORK/rc-warm")" = "0" ] \
   && grep -q '等待启动窗口' "$WORK/out-warm.log" \
   && grep -q '后就绪' "$WORK/out-warm.log" \
   && grep -q 'SMOKE PASS (quick)' "$WORK/out-warm.log"; then
  ok "场景 1（对应排练实证）：启动窗口内失败后就绪——等待后 PASS（旧版首探即 FAIL 的假失败形态已消除）"
else
  bad "场景 1：rc=$(cat "$WORK/rc-warm")——$(tail -8 "$WORK/out-warm.log")"
fi

echo "── 场景 2（负控）：/healthz 始终失败——超时后仍 FAIL"
start_ts=$(date +%s)
run_quick cold STUB_CURL_ALWAYS_FAIL=1 YX_SMOKE_SPAWNER_READY_TIMEOUT=5 YX_SMOKE_SPAWNER_READY_INTERVAL=1
elapsed=$(( $(date +%s) - start_ts ))
if [ "$(cat "$WORK/rc-cold")" = "1" ] \
   && grep -q '仍未就绪' "$WORK/out-cold.log" \
   && grep -q 'Connection refused' "$WORK/out-cold.log" \
   && grep -q 'SMOKE FAIL' "$WORK/out-cold.log"; then
  ok "场景 2a（负控）：超时后仍 FAIL（退出码 1）+ 最后一次失败原因如实给出——耐心等待没有变成永不失败"
else
  bad "场景 2a：rc=$(cat "$WORK/rc-cold")——$(tail -8 "$WORK/out-cold.log")"
fi
# 有界性实证：总耗时应 ≈ 超时 + 其余用例耗时，绝不无限挂住（上限给宽余量）
if [ "$elapsed" -lt 30 ]; then
  ok "场景 2b：等待有界——全程 ${elapsed}s（5s 超时 + 其余用例），没有无限挂住"
else
  bad "场景 2b：全程 ${elapsed}s 超出有界预期"
fi
# 失败语义如实：spawner 未就绪但其余用例（桩环境全过）仍被照常执行并记录
if grep -q 'PASS  网关接线' "$WORK/out-cold.log" && grep -q 'FAIL  spawner /healthz' "$WORK/out-cold.log"; then
  ok "场景 2c：失败计数语义未变——spawner FAIL 与其余 PASS 分行如实记录，不是跳过也不是放行"
else
  bad "场景 2c：结果行不符合——$(grep -E 'PASS|FAIL' "$WORK/out-cold.log" | head -5)"
fi

echo "── 场景 3：开始就绪——零等待路径"
run_quick hot STUB_CURL_FAIL_TIMES=0 YX_SMOKE_SPAWNER_READY_TIMEOUT=30 YX_SMOKE_SPAWNER_READY_INTERVAL=1
if [ "$(cat "$WORK/rc-hot")" = "0" ] \
   && ! grep -q '等待启动窗口' "$WORK/out-hot.log" \
   && grep -q 'SMOKE PASS (quick)' "$WORK/out-hot.log"; then
  ok "场景 3：就绪态不引入无谓等待，正常 PASS"
else
  bad "场景 3：rc=$(cat "$WORK/rc-hot")——$(tail -6 "$WORK/out-hot.log")"
fi

echo
echo "PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
  echo "SMOKE-WAIT SELFTEST PASS"
  exit 0
else
  echo "SMOKE-WAIT SELFTEST FAIL"
  exit 1
fi
