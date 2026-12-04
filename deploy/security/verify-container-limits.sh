#!/usr/bin/env bash
# TASK-4.1 容器加固本机/云上通用验证脚本。
#
#   ./verify-container-limits.sh
#   IMAGE=yx-harness:m1 RUNTIME=runsc ./verify-container-limits.sh   # 云上
#
# 只做只读检查（不写数据卷、不联网、不调用模型）。任何一项失败退出码非 0。
# macOS 的 Docker Desktop 没有 runsc，RUNTIME 请留空（等价 runc）；
# 云上验证 gVisor 时传 RUNTIME=runsc。

set -u

IMAGE="${IMAGE:-yx-harness:m1}"
RUNTIME="${RUNTIME:-}"
NODE_BIN="${NODE_BIN:-/usr/local/bin/node}"
ID_BIN="${ID_BIN:-/usr/bin/id}"
SH_BIN="${SH_BIN:-/bin/sh}"
# 生产值（spawner 默认 256）。云上实测：runsc 的 sandbox 自身要占用几十个
# pid，限制低于 ~32 时容器根本起不来；不要再用 16 这种过小值做探测。
PIDS_LIMIT="${PIDS_LIMIT:-256}"

failures=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; failures=$((failures + 1)); }

if ! command -v docker >/dev/null 2>&1; then
  echo "docker 不可用" >&2
  exit 2
fi
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "镜像不存在：$IMAGE（先构建 deploy/images/harness/Dockerfile）" >&2
  exit 2
fi

run_args=(run --rm)
if [ -n "$RUNTIME" ]; then
  run_args+=(--runtime "$RUNTIME")
fi

echo "== 容器加固验证：image=$IMAGE runtime=${RUNTIME:-default} =="

# 1. 非 root
uid="$(docker "${run_args[@]}" --entrypoint "$ID_BIN" "$IMAGE" -u 2>/dev/null || true)"
if [ "$uid" = "10001" ]; then
  pass "非 root：id -u = 10001"
else
  fail "非 root：期望 10001，实际 '${uid:-<空>}'"
fi

# 2. 只读 rootfs
readonly_result="$(docker "${run_args[@]}" --read-only --entrypoint "$SH_BIN" "$IMAGE" -c \
  'touch /yx-probe 2>/dev/null && echo WRITABLE || echo READONLY' 2>/dev/null || true)"
if [ "$readonly_result" = "READONLY" ]; then
  pass "只读 rootfs"
else
  fail "只读 rootfs：实际 '${readonly_result:-<空>}'"
fi

# 3. capabilities
cap="$(docker "${run_args[@]}" --cap-drop ALL --entrypoint "$SH_BIN" "$IMAGE" -c \
  'grep CapEff /proc/self/status' 2>/dev/null | awk '{print $2}' || true)"
if [ "$cap" = "0000000000000000" ]; then
  pass "cap-drop ALL：CapEff = 0"
else
  fail "cap-drop ALL：CapEff = '${cap:-<空>}'"
fi

# 4. 内存上限：768m 下 300MB 成功、1GB 被 OOM（137）
docker "${run_args[@]}" --memory=768m --memory-swap=768m --entrypoint "$NODE_BIN" "$IMAGE" \
  -e 'const b=Buffer.alloc(300*1024*1024); b.fill(7)' >/dev/null 2>&1
within_status=$?
if [ "$within_status" -eq 0 ]; then
  pass "内存上限：300MB 在 768m 内可分配"
else
  fail "内存上限：300MB 在 768m 内失败（exit $within_status）"
fi

docker "${run_args[@]}" --memory=768m --memory-swap=768m --entrypoint "$NODE_BIN" "$IMAGE" \
  -e 'const b=Buffer.alloc(1024*1024*1024); b.fill(7)' >/dev/null 2>&1
over_status=$?
if [ "$over_status" -eq 137 ]; then
  pass "内存上限：1GB 被 OOM kill（exit 137）"
else
  fail "内存上限：1GB 期望 137，实际 $over_status"
fi

# 5. pids 上限：在限额以上继续 fork，必须被内核拒绝。
#    runc 报 "Cannot fork"；gVisor(runsc) 报 "Cannot allocate memory"
#    （fork 返回 ENOMEM）。两种签名都算限制生效。
pids_try=$((PIDS_LIMIT + 100))
pids_out="$(docker "${run_args[@]}" --pids-limit "$PIDS_LIMIT" --entrypoint "$SH_BIN" "$IMAGE" -c \
  "i=0; while [ \$i -lt $pids_try ]; do sleep 5 & i=\$((i+1)); done; echo forked=\$i; wait" 2>&1)"
pids_status=$?
if printf '%s' "$pids_out" | grep -q "forked=${pids_try}"; then
  fail "pids 上限：${PIDS_LIMIT} 下 fork 了 ${pids_try} 个进程仍未被拒绝"
elif printf '%s' "$pids_out" | grep -Eqi 'docker: |OCI runtime|starting container|sandbox exited'; then
  fail "pids 上限：容器未能启动（输出：${pids_out}）"
elif printf '%s' "$pids_out" | grep -Eqi 'cannot fork|cannot allocate memory|resource temporarily unavailable'; then
  pass "pids 上限：${PIDS_LIMIT} 时继续 fork 被拒绝"
elif [ "$pids_status" -ne 0 ]; then
  # gVisor 在 pids 耗尽时可能直接让 shell 以非 0 退出且不打印错误；
  # 只要循环没有跑完（没有 forked=$pids_try），就说明限额生效。
  pass "pids 上限：${PIDS_LIMIT} 时 fork 未完成（exit ${pids_status}${pids_out:+；输出：${pids_out}}）"
else
  fail "pids 上限：未观察到 fork 拒绝（exit ${pids_status}；输出：${pids_out:-<空>}）"
fi

echo "== 失败项：$failures =="
exit "$failures"
