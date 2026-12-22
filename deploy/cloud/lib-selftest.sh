#!/usr/bin/env bash
# lib-selftest.sh —— lib-runsc.sh / lib-certs.sh 的离线自测（2026-12-22 发布
# 脚本冷启动与健壮性修复，staging 排练发现 #1/#10）。
#
#   bash deploy/cloud/lib-selftest.sh
#
# 不连生产、不动 docker daemon（docker 全部用桩）、不产生任何费用。覆盖：
#   1. runsc 已注册（快输出）→ 新检查 rc 0；
#   2. SIGPIPE 竞态变异体：桩 docker info 先输出含 runsc 的行、sleep 后继续写
#      ——旧写法 `docker info | grep -q runsc` 在 pipefail 下必败（producer
#      退出码 141/1），新写法（capture-first）稳定通过；
#   3. daemon 不可达：新检查报「docker info 自身失败」语义（rc 1），且 stderr
#      诊断保留——绝不是「runsc 未注册」（rc 2）；
#   4. docker info 成功但无 runsc → rc 2（「未注册」语义）；
#   5. 静态守卫：deploy.sh / release.sh 不再含裸 `docker info ... | grep` 形态；
#   6. lib-certs.sh：缺失时生成（openssl 配方与 deploy.sh 同源）、幂等不覆盖、
#      权限 0644/0600；
#   7. 静态守卫：deploy.sh 的 docker-cli-binary 复制含 YX_DOCKER_CLI_BINARY
#      开关（与 staging-up.sh 同一语义，staging 排练发现 #9）。

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "ok    $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL  $*" >&2; }

# ── 桩 docker ─────────────────────────────────────────────────────────────
# STUB_DOCKER_MODE 控制 docker info 行为：
#   runsc-fast   正常输出含 runsc
#   runsc-slow   先写含 runsc 的行 → sleep → 继续写（SIGPIPE 竞态确定性复现：
#                grep -q 命中即退关管道后 producer 必然写向已关闭管道）
#   no-runsc     正常输出不含 runsc
#   daemon-down  非零退出 + stderr 诊断（模拟 daemon 不可达）
mkdir -p "$WORK/stubbin"
cat > "$WORK/stubbin/docker" <<'EOF'
#!/usr/bin/env bash
if [ "$1" != "info" ]; then
  echo "stub docker: unsupported command $*" >&2
  exit 1
fi
case "${STUB_DOCKER_MODE:-runsc-fast}" in
  runsc-fast)
    printf 'Client:\nServer:\n Runtimes: io.containerd.runc.v2 runc runsc\n Default Runtime: runsc\n'
    ;;
  runsc-slow)
    # python 保证「写入已关闭管道」是外部可见的非零退出（BrokenPipeError →
    # 退出码 1；C 程序则是 SIGPIPE → 141）。pipefail 要抓的就是这个非零。
    python3 -c '
import sys, time
sys.stdout.write("Runtimes: runc runsc\n")
sys.stdout.flush()
time.sleep(0.4)
sys.stdout.write("more lines after the match\n" * 200)
sys.stdout.flush()
'
    ;;
  no-runsc)
    printf 'Client:\nServer:\n Runtimes: io.containerd.runc.v2 runc\n Default Runtime: runc\n'
    ;;
  daemon-down)
    printf 'ERROR: Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n' >&2
    exit 1
    ;;
esac
EOF
chmod +x "$WORK/stubbin/docker"
export PATH="$WORK/stubbin:$PATH"

# shellcheck source=deploy/cloud/lib-runsc.sh
. "$HERE/lib-runsc.sh"

echo "── 场景 1：runsc 已注册（正常输出）"
STUB_DOCKER_MODE=runsc-fast check_runsc_registered 2>"$WORK/err1"
rc=$?
if [ "$rc" = 0 ]; then
  ok "场景 1：runsc 已注册 → rc 0"
else
  bad "场景 1：rc=$rc（期望 0）——$(cat "$WORK/err1")"
fi

echo "── 场景 2：SIGPIPE 竞态变异体（先命中 runsc、sleep 后继续写）"
# 旧写法复现：`docker info | grep -q runsc` 在 pipefail 下——grep 命中即退关
# 管道，producer sleep 后继续写必然写向已关闭管道，非零退出使整条管道失败。
# 连续跑 5 次：只要有一次失败即证明竞态存在（理论上每次都该败——grep 关闭
# 管道发生在 producer sleep 期间，不是概率事件）。
old_fails=0
for i in 1 2 3 4 5; do
  ( set -o pipefail; STUB_DOCKER_MODE=runsc-slow docker info 2>/dev/null | grep -q runsc ) || old_fails=$((old_fails + 1))
done
if [ "$old_fails" -ge 1 ]; then
  ok "场景 2a（变异体验证）：旧写法 docker info|grep -q 在慢写 producer 下 ${old_fails}/5 次失败——SIGPIPE 竞态复现"
else
  bad "场景 2a：旧写法 5 次全过——SIGPIPE 竞态未复现（桩或管道语义不符，验证无效）"
fi
# 新写法：同一慢写 producer 下必须稳定通过（输出完整捕获后才判定，无管道）
new_fails=0
for i in 1 2 3 4 5; do
  STUB_DOCKER_MODE=runsc-slow check_runsc_registered 2>/dev/null || new_fails=$((new_fails + 1))
done
if [ "$new_fails" = 0 ]; then
  ok "场景 2b：新写法（capture-first）同一慢写 producer 下 5/5 次稳定通过"
else
  bad "场景 2b：新写法失败 ${new_fails}/5 次——capture-first 未生效"
fi

echo "── 场景 3：daemon 不可达与「无 runsc」分开报错"
STUB_DOCKER_MODE=daemon-down check_runsc_registered 2>"$WORK/err3"
rc=$?
if [ "$rc" = 1 ] && grep -q "docker info 自身失败" "$WORK/err3" \
   && grep -q "Cannot connect to the Docker daemon" "$WORK/err3"; then
  ok "场景 3a：daemon 不可达 → rc 1 + 「docker info 自身失败」语义 + stderr 诊断保留（不是「runsc 未注册」）"
else
  bad "场景 3a：rc=$rc（期望 1）——$(cat "$WORK/err3")"
fi
STUB_DOCKER_MODE=no-runsc check_runsc_registered 2>"$WORK/err4"
rc=$?
if [ "$rc" = 2 ]; then
  ok "场景 3b：docker info 成功但无 runsc → rc 2（「未注册」语义，与 daemon 故障区分）"
else
  bad "场景 3b：rc=$rc（期望 2）"
fi

echo "── 场景 4：静态守卫——deploy.sh / release.sh 不再含裸 docker info|grep 形态"
leak=""
grep -n 'docker info[^|]*| *grep' "$HERE/deploy.sh" 2>/dev/null && leak="$leak deploy.sh"
grep -n 'docker info[^|]*| *grep' "$HERE/release.sh" 2>/dev/null && leak="$leak release.sh"
grep -n 'docker info[^|]*| *grep' "$HERE/issue-cert.sh" 2>/dev/null && leak="$leak issue-cert.sh"
if [ -z "$leak" ]; then
  grep -q 'lib-runsc.sh' "$HERE/deploy.sh" && grep -q 'lib-runsc.sh' "$HERE/release.sh" \
    && ok "场景 4：两脚本无裸 docker info|grep 形态，且均 source lib-runsc.sh" \
    || bad "场景 4b：裸形态没了但 lib-runsc.sh 未被两脚本引用"
else
  bad "场景 4：仍含裸 docker info|grep 形态:$leak"
fi

echo "── 场景 5：lib-certs.sh 自签证书生成"
# shellcheck source=deploy/cloud/lib-certs.sh
. "$HERE/lib-certs.sh"
mkdir -p "$WORK/certs"
out5="$(yx_selfsign_wildcard_cert "$WORK/certs")"
if [ "$out5" = "created" ] && [ -s "$WORK/certs/wildcard.crt" ] && [ -s "$WORK/certs/wildcard.key" ]; then
  # 配方一致性核对：SAN 必须覆盖 apex + 通配（与 deploy.sh 原配方逐字相同）
  san="$(openssl x509 -in "$WORK/certs/wildcard.crt" -noout -ext subjectAltName 2>/dev/null)"
  if printf '%s' "$san" | grep -q 'anxinban.art' && printf '%s' "$san" | grep -q '\*.anxinban.art'; then
    ok "场景 5a：缺失时生成——证书含 apex+通配 SAN（与 deploy.sh 配方同源）"
  else
    bad "场景 5a：证书 SAN 不符——$san"
  fi
  crt_sum_before="$(shasum -a 256 "$WORK/certs/wildcard.crt" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/certs/wildcard.crt" | cut -d' ' -f1)"
  out5b="$(yx_selfsign_wildcard_cert "$WORK/certs")"
  crt_sum_after="$(shasum -a 256 "$WORK/certs/wildcard.crt" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/certs/wildcard.crt" | cut -d' ' -f1)"
  if [ "$out5b" = "present" ] && [ "$crt_sum_before" = "$crt_sum_after" ]; then
    ok "场景 5b：幂等——已存在不覆盖（内容逐字节不变）"
  else
    bad "场景 5b：幂等失效（out=$out5b，sum 变化：$crt_sum_before → $crt_sum_after）"
  fi
  # GNU stat 对 BSD 的 -f 格式不是报错退出而是把用法错误打到 stdout——不能靠
  # || 退化链（macOS 失败信息进 stderr 干净、Linux 进 stdout 污染捕获值，
  # CI 实证）。按平台分支各调各的。
  if stat -f '%Lp' "$WORK/certs/wildcard.key" >/dev/null 2>&1; then
    key_perm="$(stat -f '%Lp' "$WORK/certs/wildcard.key")"
  else
    key_perm="$(stat -c '%a' -- "$WORK/certs/wildcard.key" 2>/dev/null)"
  fi
  if [ "$key_perm" = "600" ]; then
    ok "场景 5c：私钥权限 0600（公钥 0644）"
  else
    bad "场景 5c：私钥权限 $key_perm（期望 600）"
  fi
else
  bad "场景 5a：证书未生成（out=$out5）"
fi

echo "── 场景 5d/5e：半残留（只缺一份）——incomplete，不覆盖任何文件（评审 P2-1）"
# 形态一：只有 crt 没有 key
mkdir -p "$WORK/certs-half1"
cp "$WORK/certs/wildcard.crt" "$WORK/certs-half1/wildcard.crt"
crt_half_before="$(shasum -a 256 "$WORK/certs-half1/wildcard.crt" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/certs-half1/wildcard.crt" | cut -d' ' -f1)"
out5d="$(yx_selfsign_wildcard_cert "$WORK/certs-half1" 2>"$WORK/err5d")"
crt_half_after="$(shasum -a 256 "$WORK/certs-half1/wildcard.crt" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/certs-half1/wildcard.crt" | cut -d' ' -f1)"
if [ "$out5d" = "incomplete" ] \
   && [ "$crt_half_before" = "$crt_half_after" ] \
   && [ ! -e "$WORK/certs-half1/wildcard.key" ] \
   && grep -q "wildcard.key 缺失" "$WORK/err5d"; then
  ok "场景 5d：只有 crt——incomplete、crt 逐字节不变、key 未被创建、stderr 点名缺 key"
else
  bad "场景 5d：out=$out5d key存在=$([ -e "$WORK/certs-half1/wildcard.key" ] && echo 是 || echo 否) err=$(cat "$WORK/err5d")"
fi
# 形态二：只有 key 没有 crt
mkdir -p "$WORK/certs-half2"
cp "$WORK/certs/wildcard.key" "$WORK/certs-half2/wildcard.key"
key_half_before="$(shasum -a 256 "$WORK/certs-half2/wildcard.key" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/certs-half2/wildcard.key" | cut -d' ' -f1)"
yx_selfsign_wildcard_cert "$WORK/certs-half2" >"$WORK/out5e" 2>"$WORK/err5e"
out5e="$(head -1 "$WORK/out5e")"
key_half_after="$(shasum -a 256 "$WORK/certs-half2/wildcard.key" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/certs-half2/wildcard.key" | cut -d' ' -f1)"
if [ "$out5e" = "incomplete" ] \
   && [ "$key_half_before" = "$key_half_after" ] \
   && [ ! -e "$WORK/certs-half2/wildcard.crt" ] \
   && grep -q "wildcard.crt 缺失" "$WORK/err5e"; then
  ok "场景 5e：只有 key——incomplete、key 逐字节不变、crt 未被创建、stderr 点名缺 crt"
else
  bad "场景 5e：out=$out5e crt存在=$([ -e "$WORK/certs-half2/wildcard.crt" ] && echo 是 || echo 否) err=$(cat "$WORK/err5e")"
fi
# 空文件也算缺失（-s 语义）：空 crt + 有效 key = 半残留
mkdir -p "$WORK/certs-half3"
cp "$WORK/certs/wildcard.key" "$WORK/certs-half3/wildcard.key"
: > "$WORK/certs-half3/wildcard.crt"
out5f="$(yx_selfsign_wildcard_cert "$WORK/certs-half3" 2>/dev/null)"
if [ "$out5f" = "incomplete" ] && [ ! -s "$WORK/certs-half3/wildcard.crt" ]; then
  ok "场景 5f：空 crt + 有效 key——按半残留 incomplete 处理（-s 非空语义）"
else
  bad "场景 5f：out=$out5f"
fi
# 调用方接线静态守卫：deploy.sh 与 staging-up.sh 都必须有 incomplete 分支且
# 走 fail（调用方非零退出的语义由 fail 函数保证；动态端到端见 release-selftest）。
# 这是静态 grep 守卫不是端到端执行——调用方脚本的其余前置（root/docker/密钥）
# 在自测环境凑不齐，端到端成本远大于这条接缝的风险。
echo "── 场景 5g：静态守卫——两个调用方都处理 incomplete 分支"
if grep -q 'incomplete) fail' "$HERE/deploy.sh" \
   && grep -q 'incomplete) fail' "$HERE/staging-up.sh" \
   && grep -q 'incomplete' "$HERE/deploy.sh" \
   && ! grep -q 'incomplete) echo' "$HERE/deploy.sh"; then
  ok "场景 5g：deploy.sh 与 staging-up.sh 的 incomplete 分支走 fail（半残留=非零退出）"
else
  bad "场景 5g：调用方缺 incomplete fail 分支"
fi

echo "── 场景 6：静态守卫——staging-up.sh 含证书补齐调用（staging 排练发现 #1）"
echo "    （本场景是静态 grep 接线守卫，不是 staging-up 端到端执行）"
if grep -q 'yx_selfsign_wildcard_cert' "$HERE/staging-up.sh" \
   && grep -q 'lib-certs.sh' "$HERE/staging-up.sh"; then
  ok "场景 6：staging-up.sh 经 lib-certs.sh 补齐证书"
else
  bad "场景 6：staging-up.sh 缺证书补齐调用"
fi

echo "── 场景 7：静态守卫——deploy.sh 的 docker-cli-binary 含跨架构开关（发现 #9）"
echo "    （本场景是静态 grep 接线守卫，不是 deploy.sh 端到端执行）"
if grep -q 'YX_DOCKER_CLI_BINARY' "$HERE/deploy.sh" \
   && grep -q 'YX_DOCKER_CLI_BINARY 指向的文件不存在' "$HERE/deploy.sh"; then
  ok "场景 7：deploy.sh 支持 YX_DOCKER_CLI_BINARY 显式指定 + 不存在时明确失败（与 staging-up.sh 同一开关语义）"
else
  bad "场景 7：deploy.sh 缺 YX_DOCKER_CLI_BINARY 开关或缺失校验"
fi

echo
echo "PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
  echo "LIB SELFTEST PASS"
  exit 0
else
  echo "LIB SELFTEST FAIL"
  exit 1
fi
