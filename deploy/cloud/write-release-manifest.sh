#!/bin/bash
# write-release-manifest.sh —— A5 试点派生与校验（2026-12-21，PR29 第三轮评审返修）
#
# 用法：bash write-release-manifest.sh [--print-build-list|--validate-only] [deploy/cloud 目录]
#   默认模式：派生 + 校验 + 写清单（见下）。
#   --print-build-list 模式：只读 .env 计算「本次应参与 compose 批次构建的服务
#   清单」打印到 stdout（带可选镜像钉的服务被剔除——钉在场时 compose build 会
#   用当前源码覆盖钉标签，digest 钉直接构建失败，评审 P1-2），不写文件不校验。
#   deploy.sh 用它决定 $COMPOSE build 的服务列表，单一事实源。
#   --validate-only 模式（PR #31 评审 P2 返修）：只跑校验（开关真值/激活一致性/
#   密钥目录/镜像钉存在性），不要求 release-manifest.env 存在、不写任何文件。
#   release.sh 前置检查用它把「备份完成后 deploy 必败」的 A5 配置缺口提前到
#   零副作用阶段拦下。
#
# 做什么：
#   1. 读取 .env（shell 环境覆盖同名键，与 compose 的 --env-file 语义一致），
#      按总开关 YX_A5_PILOT_ON 的状态派生 YX_A5_KEYDIR_BIND_SOURCE 并写进
#      release-manifest.env（只更新这一行，镜像行是 deploy.sh 的所有物，原样保留）。
#        - 开关为空 → 派生值 ./a5-vkey-placeholder（关闭态 bind 源是仓库内空目录）
#        - 开关为 1 → 校验 YX_A5_HOST_VIRTUAL_KEY_DIR（非空/绝对路径/宿主存在/是目录），
#          通过才派生真实目录；任一不过即失败（宁可激活失败，不可半接线）
#   2. 校验激活一致性（compose 插值做不到的跨字段检查）：
#        - 开关非空时必须精确为 1（0 / yes / on 等一律拒绝——compose :+ 语义下
#          任何非空值都是「开」，0 是运维最容易写错的一档）
#        - 开关为 1 时 .env（或 shell）的 COMPOSE_PROFILES 必须以逗号元素精确
#          包含 a5-pilot（compose 层另有 x-a5-profile-gate 哨兵兜底，但它只能
#          判空，判不了内容；CLI --profile 对插值不可见，不参与契约）
#        - 开关为空时若 COMPOSE_PROFILES 含 a5-pilot 也失败——这是「误激活」形态，
#          镜像展开为空串会让 up 在启动期才失败，提前到这里拦下
#   3. 镜像钉校验：YX_A5_{SPAWNER,GATEWAY,STUDY_BACKEND}_IMAGE 设了就必须在
#      docker 本地 inspect 成功。否则 compose up 会按 build 段现场构建一个同名
#      镜像顶上——「只用经验证的成对镜像」机制被部署流程自己打破（评审 P1-2）。
#      钉的形态不限（普通标签 / repo@sha256:digest / 裸 sha256 id），inspect 通即算在。
#
# 何时跑：
#   - deploy.sh 内部：写完镜像行之后立刻调用（任何部署路径都过同一组校验）；
#   - 试点激活/停用：编辑 .env 后手工跑一次，再执行 compose up（README 有步骤）。
#
# 不做的事：不写镜像行（deploy.sh 的职责）、不启动容器、不连网络。

set -euo pipefail

MODE=derive
if [ "${1:-}" = "--print-build-list" ]; then MODE=print-build-list; shift; fi
if [ "${1:-}" = "--validate-only" ]; then MODE=validate-only; shift; fi
cd "${1:-$(cd "$(dirname "$0")" && pwd)}"
ENV_FILE=.env
MANIFEST=release-manifest.env
PLACEHOLDER=./a5-vkey-placeholder

fail() { echo "[write-release-manifest] FAIL: $*" >&2; exit 1; }


if [ "$MODE" = "print-build-list" ]; then
  # 只计算构建清单：固定五服务 + 无钉的三服务。env 读取规则与主模式一致
  #（shell 覆盖 .env；.env 重复键后者生效）。
  penvval() {
    if [ "${!1+x}" = "x" ]; then printf '%s' "${!1}"; return 0; fi
    grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true
  }
  list="web-proxy browser photo-deck study-press docker-api-proxy radar"
  [ -z "$(penvval YX_A5_SPAWNER_IMAGE)" ] && list="$list spawner"
  [ -z "$(penvval YX_A5_GATEWAY_IMAGE)" ] && list="$list gateway-front"
  [ -z "$(penvval YX_A5_STUDY_BACKEND_IMAGE)" ] && list="$list study-backend"
  echo "$list"
  exit 0
fi

[ -f "$ENV_FILE" ] || fail ".env 不存在——先复制 .env.example 并填写"
if [ "$MODE" != "validate-only" ]; then
  [ -f "$MANIFEST" ] || fail "release-manifest.env 不存在——先跑一次 deploy.sh（镜像行由它写入）"
fi

# ── env 读取：shell 环境优先，其次 .env（与 compose --env-file 的覆盖序一致）──
envval() {
  # $1 = 变量名。shell 已设（含显式空串也算设了，与 compose 行为一致）时直接回。
  if [ "${!1+x}" = "x" ]; then printf '%s' "${!1}"; return 0; fi
  # .env 里取最后一次赋值（compose 对重复键也是后者生效）。忽略注释与空行；
  # 值不做引号展开——.env.example 的值都是无引号 plain scalar。
  grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- || true
}

SWITCH=$(envval YX_A5_PILOT_ON)
PROFILES=$(envval COMPOSE_PROFILES)
KEYDIR=$(envval YX_A5_HOST_VIRTUAL_KEY_DIR)

has_profile() {
  # 逗号分隔元素精确匹配 a5-pilot（子串匹配会放行 a5-pilot-x 之类的笔误）
  local IFS=','
  for p in $PROFILES; do
    # shellcheck disable=SC2086
    [ "$(echo "$p" | tr -d '[:space:]')" = "a5-pilot" ] && return 0
  done
  return 1
}

# ── 1. 开关真值校验：非空必须精确为 1 ────────────────────────────────────
if [ -n "$SWITCH" ] && [ "$SWITCH" != "1" ]; then
  fail "YX_A5_PILOT_ON='$SWITCH' 非法：compose 的 :+ 语义下任何非空值都是『开』，本仓库只接受精确的 1；要关闭请把整行清空或注释（YX_A5_PILOT_ON=0 不会关闭！）"
fi

# ── 2. 激活一致性 ────────────────────────────────────────────────────────
if [ "$SWITCH" = "1" ]; then
  has_profile || fail "YX_A5_PILOT_ON=1 但 COMPOSE_PROFILES 不含 a5-pilot（当前 '${PROFILES:-空}'）。激活契约：.env 里写 COMPOSE_PROFILES=a5-pilot；CLI --profile 对 compose 插值不可见，不构成激活"
else
  if has_profile; then
    fail "COMPOSE_PROFILES 含 a5-pilot 但总开关为空——这是误激活形态（a5 服务镜像将展开为空串）。要么 YX_A5_PILOT_ON=1 走激活流程，要么从 COMPOSE_PROFILES 移除 a5-pilot"
  fi
fi

# ── 3. 密钥目录校验与 bind 源派生 ────────────────────────────────────────
if [ "$SWITCH" = "1" ]; then
  [ -n "$KEYDIR" ] || fail "YX_A5_PILOT_ON=1 但 YX_A5_HOST_VIRTUAL_KEY_DIR 为空——虚拟密钥轮换目录必填"
  case "$KEYDIR" in
    /*) ;;
    *) fail "YX_A5_HOST_VIRTUAL_KEY_DIR='$KEYDIR' 必须是绝对路径（相对路径会随 compose 工作目录解析，运维语义不可靠）" ;;
  esac
  [ -e "$KEYDIR" ] || fail "YX_A5_HOST_VIRTUAL_KEY_DIR='$KEYDIR' 在宿主不存在——先创建并 chmod 0700（create_host_path:false 下缺失目录会让 study-backend 容器创建失败）"
  [ -d "$KEYDIR" ] || fail "YX_A5_HOST_VIRTUAL_KEY_DIR='$KEYDIR' 不是目录"
  BIND_SOURCE="$KEYDIR"
else
  BIND_SOURCE="$PLACEHOLDER"
fi

# ── 4. 镜像钉存在性校验（评审 P1-2 的门面：钉了就必须真实在场）───────────
pins=""
for var in YX_A5_SPAWNER_IMAGE YX_A5_GATEWAY_IMAGE YX_A5_STUDY_BACKEND_IMAGE; do
  pin=$(envval "$var")
  [ -n "$pin" ] && pins="$pins $var=$pin"
done
if [ -n "$pins" ]; then
  for pair in $pins; do
    var=${pair%%=*}; pin=${pair#*=}
    if docker image inspect "$pin" >/dev/null 2>&1; then
      echo "  镜像钉 $var=$pin 在场"
    else
      fail "镜像钉 $var=$pin 在 docker 本地不存在。钉的语义是『只用经验证的镜像』——若放任 compose up 构建缺席的同名镜像，当前源码会顶上钉位（评审 P1-2）。请先拉取/载入该镜像，或从 .env 删除这枚钉"
    fi
  done
fi

# ── 5. 派生值写回清单（只动 YX_A5_KEYDIR_BIND_SOURCE 一行）───────────────
if [ "$MODE" = "validate-only" ]; then
  if [ "$SWITCH" = "1" ]; then
    echo "[write-release-manifest] 校验通过（validate-only，激活态 bind 源 $BIND_SOURCE）"
  else
    echo "[write-release-manifest] 校验通过（validate-only，关闭态）"
  fi
  exit 0
fi
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
# 用 grep -v + 尾部追加而不是 sed 行内替换：路径里的 & 在 sed 替换侧是特殊字符，
# 不值得为「原地不动」引入转义层；env 文件的行序无语义，该行固定落到末尾。
grep -v '^YX_A5_KEYDIR_BIND_SOURCE=' "$MANIFEST" > "$tmp" 2>/dev/null || true
printf 'YX_A5_KEYDIR_BIND_SOURCE=%s\n' "$BIND_SOURCE" >> "$tmp"
cat "$tmp" > "$MANIFEST"
chmod 0644 "$MANIFEST"

if [ "$SWITCH" = "1" ]; then
  echo "[write-release-manifest] 试点激活态：bind 源 $BIND_SOURCE；COMPOSE_PROFILES 校验通过"
else
  echo "[write-release-manifest] 试点关闭态：bind 源 $BIND_SOURCE（占位空目录）"
fi
