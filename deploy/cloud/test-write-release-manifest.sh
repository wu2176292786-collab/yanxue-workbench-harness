#!/bin/bash
# test-write-release-manifest.sh —— write-release-manifest.sh 的行为级测试
#（2026-12-21，PR29 第三轮评审返修）
#
# 覆盖：开关真值/激活一致性/密钥目录校验/bind 源派生/镜像钉存在性。
# 镜像钉校验不依赖真实 docker daemon：用 PATH 前置的 docker 桩模拟
# `docker image inspect`（登记在案的引用返回 0，其余返回 1）。被测的是
# write-release-manifest.sh 的判定逻辑——inspect 退出码契约本身极薄，
# 端到端真实校验由部署路径承担。本机无 daemon 也能跑全量测试。
#
# 不启动任何 compose 服务、不连生产、不产生费用。
# 用法：bash deploy/cloud/test-write-release-manifest.sh
# 退出码：0 全部通过；1 有失败。

set -uo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$SCRIPT_DIR/write-release-manifest.sh"
PASS=0
FAIL=0

ok()   { PASS=$((PASS+1)); echo "通过 $1"; }
fail() { FAIL=$((FAIL+1)); echo "FAIL $1" >&2; }

# ── 测试夹具 ─────────────────────────────────────────────────────────────
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
mkdir -p "$ROOT/work" "$ROOT/realkeydir" "$ROOT/notadir-parent" "$ROOT/stubbin"
touch "$ROOT/notadir-parent/file"

# docker 桩：image inspect 时引用若登记在 PINS_FILE（每行一个）返回 0，
# 否则返回 1；其余子命令一律失败（防止误用）。
cat > "$ROOT/stubbin/docker" <<'STUB'
#!/bin/bash
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then
  ref="$3"
  while IFS= read -r line; do
    [ "$line" = "$ref" ] && exit 0
  done < "${PINS_FILE:-/dev/null}"
  exit 1
fi
echo "stub docker: unsupported command $*" >&2
exit 1
STUB
chmod +x "$ROOT/stubbin/docker"
export PINS_FILE="$ROOT/pins-present"
touch "$PINS_FILE"
STUB_PATH="$ROOT/stubbin:$PATH"

cd "$ROOT/work"

write_manifest() {
  cat > release-manifest.env <<'EOF'
# 测试清单
YX_LITELLM_IMAGE=yx-litellm:cloud
YX_SPAWNER_IMAGE=yx-spawner:ci000000-linux-amd64
EOF
}

run() {
  # 在干净 shell 环境里跑脚本（不继承调用方的 YX_A5_* 变量）；PATH 带 docker 桩
  env -i PATH="$STUB_PATH" HOME="$HOME" PINS_FILE="$PINS_FILE" bash "$SCRIPT" "$ROOT/work" >"$ROOT/out.txt" 2>&1
}

expect_fail() { # $1 场景名 $2 错误文本里必须出现的针
  if run; then
    fail "$1：应当失败却成功（输出：$(tail -1 "$ROOT/out.txt")）"
  elif grep -qF "$2" "$ROOT/out.txt"; then
    ok "$1"
  else
    fail "$1：失败但错误未含『$2』——实际：$(grep FAIL "$ROOT/out.txt" | head -1)"
  fi
}

expect_pass() { # $1 场景名
  if run; then ok "$1"; else fail "$1：应当成功却失败——$(grep FAIL "$ROOT/out.txt" | head -1)"; fi
}

bind_line() { grep '^YX_A5_KEYDIR_BIND_SOURCE=' release-manifest.env 2>/dev/null | cut -d= -f2-; }

# ── 1. 关闭态：无开关 → 占位目录，幂等 ──────────────────────────────────
cat > .env <<'EOF'
YX_BROWSER_PROOF_KEY=aa
EOF
write_manifest
expect_pass "关闭态（无开关）跑通"
[ "$(bind_line)" = "./a5-vkey-placeholder" ] && ok "关闭态 bind 源是占位目录" || fail "关闭态 bind 源错误：$(bind_line)"
# 幂等：再跑一次仍然单行
run >/dev/null 2>&1
[ "$(grep -c '^YX_A5_KEYDIR_BIND_SOURCE=' release-manifest.env)" = "1" ] && ok "重复运行不产生重复行" || fail "重复运行后行数 $(grep -c '^YX_A5_KEYDIR_BIND_SOURCE=' release-manifest.env)"
# 镜像行原样保留
grep -q '^YX_SPAWNER_IMAGE=yx-spawner:ci000000-linux-amd64$' release-manifest.env && ok "镜像行原样保留" || fail "镜像行被改动"

# ── 2. 关闭态 + .env 里有全套真实配置（评审场景 C）：仍然占位 ──────────
cat > .env <<EOF
YX_A5_HOST_VIRTUAL_KEY_DIR=$ROOT/realkeydir
YX_A5_PILOT_TENANT_ID=t_ci
YX_A5_BROWSER_PROOF_KEY=aa
EOF
expect_pass "关闭态+全套真实配置跑通"
[ "$(bind_line)" = "./a5-vkey-placeholder" ] && ok "关闭态全套配置 bind 源仍是占位（评审 P1-1 核心）" || fail "穿透！关闭态 bind 源=$(bind_line)"

# ── 3. 开关真值 ─────────────────────────────────────────────────────────
printf 'YX_A5_PILOT_ON=0\n' > .env
expect_fail "YX_A5_PILOT_ON=0 被拒绝" "不会关闭"
printf 'YX_A5_PILOT_ON=yes\n' > .env
expect_fail "YX_A5_PILOT_ON=yes 被拒绝" "精确的 1"

# ── 4. 激活一致性 ────────────────────────────────────────────────────────
cat > .env <<EOF
YX_A5_PILOT_ON=1
YX_A5_HOST_VIRTUAL_KEY_DIR=$ROOT/realkeydir
EOF
expect_fail "开关=1 缺 COMPOSE_PROFILES" "COMPOSE_PROFILES"

cat > .env <<EOF
YX_A5_PILOT_ON=1
COMPOSE_PROFILES=other-profile
YX_A5_HOST_VIRTUAL_KEY_DIR=$ROOT/realkeydir
EOF
expect_fail "开关=1 profile 不是 a5-pilot" "COMPOSE_PROFILES"

printf 'COMPOSE_PROFILES=a5-pilot\n' > .env
expect_fail "无开关但 profile 已激活（误激活形态）" "误激活"

# shell 环境覆盖 .env（与 compose 语义一致）
cat > .env <<EOF
YX_A5_HOST_VIRTUAL_KEY_DIR=$ROOT/realkeydir
EOF
if env -i PATH="$STUB_PATH" HOME="$HOME" PINS_FILE="$PINS_FILE" YX_A5_PILOT_ON=1 COMPOSE_PROFILES=a5-pilot bash "$SCRIPT" "$ROOT/work" >/dev/null 2>&1 && [ "$(bind_line)" = "$ROOT/realkeydir" ]; then
  ok "shell 环境的开关/profile 覆盖 .env"
else
  fail "shell 环境覆盖语义不符"
fi
# 复位到关闭态
printf 'YX_BROWSER_PROOF_KEY=aa\n' > .env
run >/dev/null 2>&1

# ── 5. 密钥目录校验 ──────────────────────────────────────────────────────
BASE_ENV="YX_A5_PILOT_ON=1
COMPOSE_PROFILES=a5-pilot"

printf '%s\n' "$BASE_ENV" > .env
expect_fail "开关=1 目录变量缺失" "YX_A5_HOST_VIRTUAL_KEY_DIR"

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=relative/path\n' "$BASE_ENV" > .env
expect_fail "相对路径被拒绝" "绝对路径"

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\n' "$BASE_ENV" "$ROOT/definitely-nonexistent" > .env
expect_fail "不存在的目录被拒绝（评审 P2）" "不存在"

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\n' "$BASE_ENV" "$ROOT/notadir-parent/file" > .env
expect_fail "非目录路径被拒绝" "不是目录"

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\n' "$BASE_ENV" "$ROOT/realkeydir" > .env
expect_pass "合法真实目录激活态跑通"
[ "$(bind_line)" = "$ROOT/realkeydir" ] && ok "激活态 bind 源是真实目录" || fail "激活态 bind 源错误：$(bind_line)"

# ── 6. 镜像钉存在性（docker 桩）─────────────────────────────────────────
PIN_TAG="yx-pr29-testpin:verified-$$"
PIN_DIGEST_REF="yx-pinned@sha256:cifedbeefcifedbeefcifedbeefcifedbeefcifedbeefcifedbeefcifedbeefcif"
PIN_BARE_ID="sha256:cibareidcibareidcibareidcibareidcibareidcibareidcibareidcibareidcibare00"
printf '%s\n%s\n%s\n' "$PIN_TAG" "$PIN_DIGEST_REF" "$PIN_BARE_ID" > "$PINS_FILE"

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\nYX_A5_SPAWNER_IMAGE=%s\n' "$BASE_ENV" "$ROOT/realkeydir" "$PIN_TAG" > .env
if run && grep -q "在场" "$ROOT/out.txt"; then
  ok "在场的钉（普通标签）通过校验"
else
  fail "在场的钉没有通过：$(tail -2 "$ROOT/out.txt")"
fi

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\nYX_A5_SPAWNER_IMAGE=%s\n' "$BASE_ENV" "$ROOT/realkeydir" "$PIN_DIGEST_REF" > .env
if run; then ok "在场的钉（repo@sha256 digest 形态）通过校验"; else fail "repo@sha256 钉没有通过：$(tail -2 "$ROOT/out.txt")"; fi

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\nYX_A5_SPAWNER_IMAGE=%s\n' "$BASE_ENV" "$ROOT/realkeydir" "$PIN_BARE_ID" > .env
if run; then ok "在场的钉（裸 sha256 id 形态）通过校验"; else fail "裸 sha256 钉没有通过：$(tail -2 "$ROOT/out.txt")"; fi

printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\nYX_A5_GATEWAY_IMAGE=missing-pin:nonexistent-%s\n' "$BASE_ENV" "$ROOT/realkeydir" "$$" > .env
expect_fail "缺席的钉被拒绝（评审 P1-2 门面）" "本地不存在"

# shell 环境里的钉同样被校验
printf '%s\nYX_A5_HOST_VIRTUAL_KEY_DIR=%s\n' "$BASE_ENV" "$ROOT/realkeydir" > .env
if env -i PATH="$STUB_PATH" HOME="$HOME" PINS_FILE="$PINS_FILE" YX_A5_STUDY_BACKEND_IMAGE="missing-shellpin:$$" bash "$SCRIPT" "$ROOT/work" >/dev/null 2>&1; then
  fail "shell 环境里的缺席钉没有被发现"
else
  ok "shell 环境里的钉同样被校验"
fi

# ── 7. 清单缺失时是硬失败（deploy.sh 前置）──────────────────────────────
printf '%s\n' "$BASE_ENV" > .env
rm -f release-manifest.env
expect_fail "清单缺失时报错并指向 deploy.sh" "deploy.sh"

# ── 8. --print-build-list（评审 P1-2 的部署侧修复）──────────────────────
bl() { env -i PATH="$STUB_PATH" HOME="$HOME" bash "$SCRIPT" --print-build-list "$ROOT/work" 2>/dev/null; }

printf 'YX_BROWSER_PROOF_KEY=aa
' > .env
[ "$(bl)" = "web-proxy browser photo-deck study-press docker-api-proxy radar spawner gateway-front study-backend" ]   && ok "无钉时构建清单含全部 9 个一方服务" || fail "无钉构建清单错误：$(bl)"

printf 'YX_A5_SPAWNER_IMAGE=pin:x
' > .env
case " $(bl) " in
  *" spawner "*) fail "带钉的 spawner 仍在构建清单里" ;;
  *) ok "带钉的 spawner 被剔除出构建清单" ;;
esac
case " $(bl) " in
  *" gateway-front "*)
    ok "无钉的 gateway-front 仍在构建清单" ;;
  *) fail "无钉的 gateway-front 被误剔除" ;;
esac

printf 'YX_A5_SPAWNER_IMAGE=pin:x
YX_A5_GATEWAY_IMAGE=pin:y
YX_A5_STUDY_BACKEND_IMAGE=pin:z
' > .env
[ "$(bl)" = "web-proxy browser photo-deck study-press docker-api-proxy radar" ]   && ok "三钉齐时只剩六个固定服务" || fail "三钉构建清单错误：$(bl)"

# shell 环境里的钉同样剔除
printf 'YX_BROWSER_PROOF_KEY=aa
' > .env
if env -i PATH="$STUB_PATH" HOME="$HOME" YX_A5_SPAWNER_IMAGE=pin:shell bash "$SCRIPT" --print-build-list "$ROOT/work" 2>/dev/null | grep -q spawner; then
  fail "shell 环境的钉没有生效于构建清单"
else
  ok "shell 环境的钉同样剔除出构建清单"
fi

# ── 9. --validate-only 模式（PR #31 评审 P2 返修，release.sh 前置检查用）───
run_vo() {
  env -i PATH="$STUB_PATH" HOME="$HOME" PINS_FILE="$PINS_FILE" bash "$SCRIPT" --validate-only "$ROOT/work" >"$ROOT/out-vo.txt" 2>&1
}
# 9a. 没有 release-manifest.env 也能跑（前置检查时清单可能尚不存在）
printf 'YX_BROWSER_PROOF_KEY=aa\n' > .env
rm -f release-manifest.env
if run_vo; then ok "validate-only：无清单文件仍跑通（关闭态）"; else fail "validate-only 无清单被拒——$(tail -1 "$ROOT/out-vo.txt")"; fi
# 9b. 绝不写文件：运行后清单不得出现
if [ ! -e release-manifest.env ]; then ok "validate-only：不写 release-manifest.env"; else fail "validate-only 竟然写了清单文件"; fi
# 9c. 非法开关真值被拒（与默认模式同一套校验）
printf 'YX_A5_PILOT_ON=0\n' > .env
if run_vo; then fail "validate-only：YX_A5_PILOT_ON=0 应当失败"; elif grep -qF "不会关闭" "$ROOT/out-vo.txt"; then ok "validate-only：非法开关真值被拒"; else fail "validate-only 失败但针不对——$(grep FAIL "$ROOT/out-vo.txt" | head -1)"; fi
# 9d. 激活态缺 profile 被拒
cat > .env <<EOF
YX_A5_PILOT_ON=1
YX_A5_HOST_VIRTUAL_KEY_DIR=$ROOT/realkeydir
EOF
if run_vo; then fail "validate-only：缺 COMPOSE_PROFILES 应当失败"; elif grep -qF "COMPOSE_PROFILES" "$ROOT/out-vo.txt"; then ok "validate-only：激活态缺 profile 被拒"; else fail "validate-only 失败但针不对——$(grep FAIL "$ROOT/out-vo.txt" | head -1)"; fi
# 9e. 激活态全合法跑通（密钥目录在场+profile 正确）
cat > .env <<EOF
YX_A5_PILOT_ON=1
COMPOSE_PROFILES=a5-pilot
YX_A5_HOST_VIRTUAL_KEY_DIR=$ROOT/realkeydir
EOF
if run_vo; then ok "validate-only：激活态全合法跑通"; else fail "validate-only 激活态全合法被拒——$(tail -1 "$ROOT/out-vo.txt")"; fi
# 9f. 密钥目录缺席在激活态被拒
cat > .env <<EOF
YX_A5_PILOT_ON=1
COMPOSE_PROFILES=a5-pilot
YX_A5_HOST_VIRTUAL_KEY_DIR=$ROOT/nonexistent-dir
EOF
if run_vo; then fail "validate-only：密钥目录缺席应当失败"; elif grep -qF "在宿主不存在" "$ROOT/out-vo.txt"; then ok "validate-only：激活态密钥目录缺席被拒"; else fail "validate-only 失败但针不对——$(grep FAIL "$ROOT/out-vo.txt" | head -1)"; fi
# 恢复关闭态
printf 'YX_BROWSER_PROOF_KEY=aa\n' > .env

echo
echo "write-release-manifest 测试：通过 ${PASS}，失败 ${FAIL}"
[ "$FAIL" = "0" ]
