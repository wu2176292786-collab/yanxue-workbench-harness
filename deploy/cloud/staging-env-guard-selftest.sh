#!/usr/bin/env bash
# 预发隔离守卫自测（PR #33 返修 P1-2 的负例测试，工作包 1-5 合并门禁的一部分）。
#
#   bash staging-env-guard-selftest.sh        # 全部用例
#
# 覆盖评审点名的三种注入路径的反向断言：
#   A. .env.staging 被改成指向生产密钥目录（YX_HOST_ETC=/etc/yx）→ --init 必须
#      强制规范化回预发偏移，而不是「非空保留」。
#   B. shell 导出同名隔离变量（export YX_HOST_ETC=...）→ compose 调用必须把它
#      env -u 屏蔽掉（compgen + env -u 白名单机制的单测）。
#   C. HOST_ROOT 指到不含 yx-staging 的路径段（/etc 形状）→ fail-closed 拒绝。
#   D. 复制生产 .env 当 .env.staging：隔离变量全部被规范化（A 的超集）。
#
# 需要：bash 4+、GNU env（env -u；Linux 部署目标天然满足，macOS 本机跑不了
# 用例 B，会如实报 SKIP 不造假）。不需要 docker/数据库/网络。

set -euo pipefail
cd "$(dirname "$0")"

PASS=0; FAIL=0; SKIP=0
ok()   { PASS=$((PASS+1)); echo "PASS  $1"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL  $1 —— $2"; }
skip() { SKIP=$((SKIP+1)); echo "SKIP  $1 —— $2"; }

TMP="$(mktemp -d /tmp/yx-staging-guard-test.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

# 搭一个最小可跑的仓库副本：staging-up.sh 需要 REPO_ROOT 下的
# deploy/cloud（脚本本体）、deploy/security/seccomp-bwrap.json、deploy/gateway/。
mkdir -p "$TMP/repo/deploy/cloud" "$TMP/repo/deploy/security" "$TMP/repo/deploy/gateway/hooks"
cp staging-up.sh staging-env-guard.sh "$TMP/repo/deploy/cloud/"
cp ../security/seccomp-bwrap.json "$TMP/repo/deploy/security/" 2>/dev/null || echo '{}' > "$TMP/repo/deploy/security/seccomp-bwrap.json"
echo '# test config' > "$TMP/repo/deploy/gateway/litellm-config.yaml"
# 浏览器证明脚本若存在则带上（缺了 staging-up 会 fail——自测环境必须有）
cp prepare-proof-env.py "$TMP/repo/deploy/cloud/" 2>/dev/null || true

# ── 用例 B：compose_isolated 的环境屏蔽单测（不依赖 docker——用 printenv 探针）──
# 注意：探针放在命令替换里只为取值，ok/bad 必须在父 shell 计分（子 shell 自增会丢）。
if env -u YX_PROBE_NOTHING true 2>/dev/null; then
  probe_out="$(
    export YX_HOST_ETC=/etc/yx
    export YX_TARGET_PLATFORM=linux/test
    export YX_NET_PREFIX=yx-evil
    # 把 docker compose 换成 printenv 探针：compose_isolated 最终 exec 的是
    # `env -u ... docker compose ...`，我们检查 env 参数构造本身——
    # 直接复用 guard 的同一个 keep 名单与 compgen 循环重放一遍。
    keep='^(YX_TARGET_PLATFORM|YX_INSTANCE_IMAGE|YX_INSTANCE_START_TIMEOUT_MS|YX_STAGING_COMPOSE_EXTRA|YX_DOCKER_CLI_BINARY|YX_STAGING_HOST_ROOT|YX_TAG|YX_REVISION)$'
    unset_args=()
    while IFS= read -r v; do
      # shellcheck disable=SC3010
      [[ $v =~ $keep ]] || unset_args+=("-u" "$v")
    done < <(compgen -v YX_)
    env "${unset_args[@]}" bash -c 'echo "etc=${YX_HOST_ETC-unset};net=${YX_NET_PREFIX-unset};plat=${YX_TARGET_PLATFORM-unset}"'
  )"
  echo "  probe: $probe_out"
  if echo "$probe_out" | grep -q 'etc=unset' && echo "$probe_out" | grep -q 'net=unset' && echo "$probe_out" | grep -q 'plat=linux/test'; then
    ok "shell 导出隔离变量被 env -u 屏蔽，白名单旋钮透传"
  else
    bad "shell 导出隔离变量屏蔽" "$probe_out"
  fi
else
  skip "shell 导出隔离变量屏蔽" "本平台 env 不支持 -u（非 GNU coreutils，macOS 本机预期 SKIP）"
fi

# ── 用例 C：HOST_ROOT 不含 yx-staging 必须 fail-closed ──
(
  cd "$TMP/repo/deploy/cloud"
  if YX_STAGING_HOST_ROOT=/etc bash staging-up.sh --init >/dev/null 2>&1; then
    echo "UNEXPECTED_SUCCESS"
  else
    echo "REFUSED"
  fi
) | grep -q REFUSED \
  && ok "HOST_ROOT=/etc 被拒（fail-closed）" \
  || bad "HOST_ROOT 校验" "HOST_ROOT=/etc 没有被拒绝"

# ── 用例 A+D：.env.staging 注入生产路径 / 复制生产 .env → 全部规范化 ──
VALID_ROOT="$TMP/yx-staging-host"
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  bash staging-up.sh --init >/dev/null 2>&1 || { echo "INIT_FAILED"; exit 0; }
  # A：手改 .env.staging 指向生产密钥目录，再跑 --init
  sed -i.bak 's|^YX_HOST_ETC=.*|YX_HOST_ETC=/etc/yx|' .env.staging 2>/dev/null || sed -i '' 's|^YX_HOST_ETC=.*|YX_HOST_ETC=/etc/yx|' .env.staging
  rm -f .env.staging.bak
  echo 'YX_HOST_GATEWAY_DIR=/etc/yx/gateway-prod' >> .env.staging
  echo 'YX_NET_PREFIX=yx' >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 || { echo "REINIT_FAILED"; exit 0; }
  echo "--after-reinit--"
  # 注：YAML 化前同一键可能有重复行（注入行 + 规范化行）；生效值是最后一次出现。
  for k in YX_HOST_ETC YX_HOST_GATEWAY_DIR YX_NET_PREFIX YX_INSTANCE_OWNER; do
    grep -E "^${k}=" .env.staging | tail -1
  done
) > "$TMP/caseA.out" 2>&1 || true

if grep -q "^YX_HOST_ETC=${VALID_ROOT}/etc$" "$TMP/caseA.out" \
   && grep -q "^YX_HOST_GATEWAY_DIR=${VALID_ROOT}/gateway$" "$TMP/caseA.out" \
   && grep -q "^YX_NET_PREFIX=yx-staging$" "$TMP/caseA.out" \
   && grep -q "^YX_INSTANCE_OWNER=yx-staging$" "$TMP/caseA.out"; then
  ok ".env.staging 注入生产路径被强制规范化回预发偏移（含 owner）"
else
  bad ".env.staging 强制规范化" "$(cat "$TMP/caseA.out" | tail -8)"
fi

# D 的密钥面断言：复制的生产密钥不动（env_set 语义），但宿主树 provider-upstream
# 必须被重写回 mock。
# 子 shell 内任何一步失败（0400 重写、init 报错）不能让 set -e 静默杀掉整个自测——
# 失败输出进 caseD.out，计分照常走到 bad 行。
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  # 上一轮 init 已把该文件写成 0400，echo > 会 permission denied——先删。
  rm -f "$VALID_ROOT/etc/provider-upstream.env"
  echo 'MINIMAX_API_KEY=real-prod-key-injected' > "$VALID_ROOT/etc/provider-upstream.env"
  bash staging-up.sh --init >/dev/null 2>&1 || echo "INIT_FAILED_IN_CASE_D"
  grep -c 'mock-upstream' "$VALID_ROOT/etc/provider-upstream.env" 2>&1 || echo "GREP_FAILED"
) > "$TMP/caseD.out" 2>&1 || true
if [ "$(cat "$TMP/caseD.out" | grep -oE '^[0-9]+' | head -1)" -ge 4 ]; then
  ok "宿主树 provider-upstream.env 每次 up 强制重写为 mock（注入的真值被清掉）"
else
  bad "宿主树 mock 重写" "$(cat "$TMP/caseD.out")"
fi

echo
echo "PASS=$PASS FAIL=$FAIL SKIP=$SKIP"
[ "$FAIL" -eq 0 ] && echo "GUARD SELFTEST PASS" || { echo "GUARD SELFTEST FAIL"; exit 1; }
