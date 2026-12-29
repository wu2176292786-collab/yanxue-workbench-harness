#!/usr/bin/env bash
# Wave2 云上部署（在云服务器的仓库副本里执行）。
#
#   cd /root/yx-workbench-cloud/deploy/cloud
#   [ -e .env ] || install -m 0600 .env.example .env   # 仅首次创建并填写配置
#   bash deploy.sh
#
# 幂等：可重复执行。每一步失败即停并打印原因。
# 不触碰任何非 yx- 资源；不写 22/80/443 端口；不重启 Docker。

set +x  # 即使调用方开启跟踪也不输出密钥
set -euo pipefail

CLOUD_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$CLOUD_DIR/../.." && pwd)"
cd "$CLOUD_DIR"

# 单文件链（2026-12-21，工作包 1-3）：compose 不再叠加 overlay；镜像标签从
# 发布清单 release-manifest.env 读取。两个 --env-file 按顺序生效，后写的清单
# 覆盖 .env 里可能残留的同名镜像变量（发布身份以清单为准）。
COMPOSE="docker compose -f docker-compose.yml --env-file .env --env-file release-manifest.env"
MANIFEST="release-manifest.env"

fail() { echo "[deploy] FAIL: $*" >&2; exit 1; }
step() { echo; echo "==[deploy]== $*"; }

if [ "${1:-}" = "--a5-pilot" ]; then
  fail "--a5-pilot 仅供 prepare-proof-env.py 准备密钥使用，试点请按 README 单独部署"
fi
[ -f .env ] || fail ".env 不存在，请先按 README 创建并填写部署配置"
[ "$(uname -s)" = "Linux" ] || fail "本脚本只能在云服务器（Linux）上执行"
[ "$(id -u)" -eq 0 ] || fail "需要 root（seccomp 安装 / nftables）"

# ── 0. 构建溯源：干净且已推送的提交，批次标签与镜像 revision ─────────────
# 镜像必须能追溯到提交：工作树脏或 HEAD 未推送时拒绝执行（原因见
# docs/plans/2026-12-21-architecture-hardening.md 问题 1 与 build-provenance.sh 头注）。
# YX_TAG=<短提交号>-<平台>：同一批次内所有一方镜像共用；YX_REVISION 是完整提交号，
# 写入每个镜像的 org.opencontainers.image.revision label。
# 放在一切写操作（/etc/yx、.env、镜像构建）之前：早失败，零副作用。
#
# 评审返修（PR #30 P1）：不能用 eval "$(script)" || fail——命令替换失败时 eval ""
# 返回 0，|| 分支永不执行；且若调用方环境残留旧 YX_TAG/YX_REVISION（上次 eval 的
# 同一运维 shell、CI 包装脚本），门禁 FAIL 后旧值会带着 stale 标签继续部署。
# 正确姿势：先 unset 防 stale 残留；命令替换的退出码单独捕获检查，再 eval。
unset YX_TAG YX_REVISION
if ! prov="$("$REPO_ROOT/deploy/cloud/build-provenance.sh" "$REPO_ROOT")"; then
  fail "构建溯源检查未通过（脏工作树或未推送提交），已停止部署"
fi
eval "$prov"
export YX_TAG YX_REVISION
# ⚠️ 变量名后不能紧跟全角字符：bash 会把「$YX_TAG（」里的全角括号当变量名
# 一部分，展开为空或报 unbound（2026-12-21 评审返修实证）。一律加花括号。
echo "[deploy] 批次标签 yx-*:${YX_TAG}（revision ${YX_REVISION}）"

# ── 0.5 构建种子校验（PR #30 评审 P1-b）────────────────────────────────────
# fonts/ocrdata/wheelhouse 被 .gitignore 忽略但会被 COPY 进镜像——git 门禁管不到
# 它们。缺失或哈希不符时干净环境构建必挂/内容不一致，必须在任何构建前校验。
# 缺失时按提示跑 seeds/provision.sh 取回（取回后自动复检）。
bash "$REPO_ROOT/deploy/cloud/seeds/verify.sh" "$REPO_ROOT" \
  || fail "构建种子校验未通过（缺失或哈希不符），已停止部署"
if grep -q '^YX_INSTANCE_IMAGE=' .env 2>/dev/null; then
  echo "[deploy] 注意：.env 里的 YX_INSTANCE_IMAGE 已被忽略——实例镜像标签由提交号决定，请从 .env 删除该项"
fi

# 必须在写 /etc/yx、生成其他令牌、修改编排或构建镜像前完成。默认不启用 A5。
python3 -I -B "$CLOUD_DIR/prepare-proof-env.py" .env || fail "浏览器证明配置未通过，已停止部署"

# ── 1. seccomp profile（Path B，R3 §6.1）─────────────────────────────────
step "1/7 安装 seccomp profile 到 /etc/yx/"
mkdir -p /etc/yx
install -m 0644 -o root -g root "$REPO_ROOT/deploy/security/seccomp-bwrap.json" /etc/yx/seccomp-bwrap.json
echo "  /etc/yx/seccomp-bwrap.json installed"

# ── 1.2 上游 provider 密钥合成（真实上游 / mock 回退）─────────────────────
# 输入文件（均 0400 root，密钥永不进 git/日志）：
#   /etc/yx/tokenfree.env   TOKENFREE_BASE_URL / TOKENFREE_API_KEY（生图）
#   /etc/yx/minimax.env     MINIMAX_CN_BASE_URL / MINIMAX_CN_API_KEY（文本）
# 输出 /etc/yx/provider-upstream.env 供 litellm 容器 env_file 注入。
# `./deploy.sh --mock` 写 mock 值，一键切回零费用链。
step "1.2/8 合成 /etc/yx/provider-upstream.env"
umask 077
if [ "${1:-}" = "--mock" ] || [ ! -f /etc/yx/tokenfree.env ] || [ ! -f /etc/yx/minimax.env ]; then
  if [ "${1:-}" != "--mock" ]; then
    echo "  注意：/etc/yx/tokenfree.env 或 minimax.env 缺失，回退 mock 上游（零费用）"
  else
    echo "  --mock：写入 mock 上游（零费用）"
  fi
  cat > /etc/yx/provider-upstream.env <<'EOF'
MINIMAX_API_BASE=http://mock-upstream:18899/v1
MINIMAX_API_KEY=mock-upstream-key
MINIMAX_BACKUP_API_BASE=http://mock-upstream:18899/v1
MINIMAX_BACKUP_API_KEY=mock-upstream-key
IMAGE_API_BASE=http://mock-upstream:18899/v1
IMAGE_API_KEY=mock-upstream-key
IMAGE_BACKUP_API_BASE=http://mock-upstream:18899/v1
IMAGE_BACKUP_API_KEY=mock-upstream-key
EOF
else
  # shellcheck disable=SC1091
  . /etc/yx/tokenfree.env
  # shellcheck disable=SC1091
  . /etc/yx/minimax.env
  # 兼容两种形态：MINIMAX_CN_* 全套，或裸 MINIMAX_API_KEY（base 用官方默认）
  MM_KEY="${MINIMAX_CN_API_KEY:-${MINIMAX_API_KEY:-}}"
  MM_BASE="${MINIMAX_CN_BASE_URL:-https://api.minimaxi.com/v1}"
  [ -n "${TOKENFREE_BASE_URL:-}" ] && [ -n "${TOKENFREE_API_KEY:-}" ] \
    || fail "/etc/yx/tokenfree.env 缺 TOKENFREE_BASE_URL/API_KEY"
  [ -n "$MM_KEY" ] || fail "/etc/yx/minimax.env 缺 MINIMAX_CN_API_KEY 或 MINIMAX_API_KEY"
  # 备用渠道（fallback）：默认与主渠道同源，保证 fallback 机制立即可用；
  # 渠道方提供独立灾备端点时，在 /etc/yx/minimax.env 或 tokenfree.env 里加
  #   MINIMAX_CN_BACKUP_BASE_URL / MINIMAX_CN_BACKUP_API_KEY
  #   TOKENFREE_BACKUP_BASE_URL / TOKENFREE_BACKUP_API_KEY
  # 即可让备用真正落在另一条链路上（deploy.sh 重跑后生效）。
  MM_BACKUP_BASE="${MINIMAX_CN_BACKUP_BASE_URL:-$MM_BASE}"
  MM_BACKUP_KEY="${MINIMAX_CN_BACKUP_API_KEY:-$MM_KEY}"
  IMG_BACKUP_BASE="${TOKENFREE_BACKUP_BASE_URL:-$TOKENFREE_BASE_URL}"
  IMG_BACKUP_KEY="${TOKENFREE_BACKUP_API_KEY:-$TOKENFREE_API_KEY}"
  cat > /etc/yx/provider-upstream.env <<EOF
MINIMAX_API_BASE=${MM_BASE}
MINIMAX_API_KEY=${MM_KEY}
MINIMAX_BACKUP_API_BASE=${MM_BACKUP_BASE}
MINIMAX_BACKUP_API_KEY=${MM_BACKUP_KEY}
IMAGE_API_BASE=${TOKENFREE_BASE_URL}
IMAGE_API_KEY=${TOKENFREE_API_KEY}
IMAGE_BACKUP_API_BASE=${IMG_BACKUP_BASE}
IMAGE_BACKUP_API_KEY=${IMG_BACKUP_KEY}
EOF
  echo "  真实上游已合成（MiniMax + tokenfree；fallback 备用渠道已写入）"
fi
chmod 0400 /etc/yx/provider-upstream.env

# ── 1.2b 搜索代理上游密钥（2026-12-05）───────────────────────────────────
# /etc/yx/deepseek.env 形态：DEEPSEEK_API_KEY=sk-...
# 密钥只进 web-proxy 容器；实例侧永远只有平台统一令牌。
# 缺失时不阻断整栈启动：web-proxy 起来但搜索接口返回 503，便于先排其他问题。
step "1.2b/8 准备 /etc/yx/search-upstream.env"
umask 077
if [ -s /etc/yx/deepseek.env ]; then
  # shellcheck disable=SC1091
  . /etc/yx/deepseek.env
  if [ -n "${DEEPSEEK_API_KEY:-}" ]; then
    printf 'DEEPSEEK_API_KEY=%s\n' "$DEEPSEEK_API_KEY" > /etc/yx/search-upstream.env
    echo "  搜索上游密钥已注入（值不打印）"
  else
    printf 'DEEPSEEK_API_KEY=\n' > /etc/yx/search-upstream.env
    echo "  警告：/etc/yx/deepseek.env 缺少 DEEPSEEK_API_KEY，搜索代理将返回 503"
  fi
else
  printf 'DEEPSEEK_API_KEY=\n' > /etc/yx/search-upstream.env
  echo "  警告：/etc/yx/deepseek.env 不存在，搜索代理将返回 503（创建后重跑 deploy.sh）"
fi
chmod 0400 /etc/yx/search-upstream.env

# ── 1.3 LiteLLM 原生 Dashboard 登录账号（第二道门）───────────────────────
# compose 的 litellm 服务把本文件列为 env_file；缺失会导致 compose 启动失败，
# 所以首次部署必须生成。改密码：删除本文件后重跑 deploy.sh 并重建 litellm。
step "1.3/8 生成 /etc/yx/litellm-ui.env（Dashboard 登录账号）"
if [ -s /etc/yx/litellm-ui.env ]; then
  echo "  已存在，跳过（密码见该文件；不进 git/日志）"
else
  UI_PASS="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)"
  cat > /etc/yx/litellm-ui.env <<EOF
UI_USERNAME=ops-admin
UI_PASSWORD=${UI_PASS}
EOF
  chmod 0400 /etc/yx/litellm-ui.env
  echo "  账号已生成：ops-admin（密码只在 /etc/yx/litellm-ui.env）"
fi

# ── 1.4 全局模型 / 插件管理台的宿主目录与分发令牌 ────────────────────────
# 目录：catalog.json 由 Spawner 物化（不含密钥）；keys/ 下是管理台添加的
# 渠道密钥（0400）；plugins/ 是插件包（0400）。LiteLLM / gateway-front 只读挂载。
# 令牌：实例内网拉取 catalog/插件包时校验；只追加一次，轮换时手动改 .env。
step "1.4/8 准备 /etc/yx/agent-config 与分发令牌"
mkdir -p /etc/yx/agent-config/keys /etc/yx/agent-config/plugins
# 父目录 0755：catalog.json 要被非 root 的 gateway-front（uid 1000）与
# litellm（uid 65532）只读消费（云上实测 0750 会 Permission denied，
# 表现为管理台加了模型但调用仍 403 model_not_allowed）。
# keys/plugins 保持 0700，仅 root（Spawner）可读。
chmod 0755 /etc/yx/agent-config
chmod 0700 /etc/yx/agent-config/keys /etc/yx/agent-config/plugins
if grep -q '^YX_PLATFORM_CONFIG_TOKEN=' .env; then
  echo "  分发令牌已存在，跳过"
else
  PLATFORM_TOKEN="$(openssl rand -hex 32)"
  printf '\nYX_PLATFORM_CONFIG_TOKEN=%s\n' "$PLATFORM_TOKEN" >> .env
  chmod 0600 .env
  echo "  已生成分发令牌并追加到 deploy/cloud/.env（不进 git/日志）"
fi
# 浏览器服务令牌（2026-12-05）：
#   YX_BROWSER_TOKEN        web-proxy → yx-browser 的调用令牌
#   YX_BROWSER_PROXY_TOKEN  浏览器 Chromium → web-proxy:8098 的 CONNECT 认证
# 两者都不进实例；实例只拿平台统一令牌。
for token_name in YX_BROWSER_TOKEN YX_BROWSER_PROXY_TOKEN YX_RADAR_INTERNAL_TOKEN; do
  if grep -q "^${token_name}=" .env; then
    echo "  ${token_name} 已存在，跳过"
  else
    printf '\n%s=%s\n' "$token_name" "$(openssl rand -hex 32)" >> .env
    chmod 0600 .env
    echo "  已生成 ${token_name} 并追加到 deploy/cloud/.env（不进 git/日志）"
  fi
done

# ── 1.5 自签通配证书（内测形态；生产换 DNS-01 真证书，见 README）────────────
step "1.5/8 自签通配证书 *.anxinban.art"
# 配方唯一事实源在 lib-certs.sh（staging-up.sh 共用——2026-12-22 staging
# 排练发现 #1：预发起栈没有这段配方，全新机器 caddy 永远 Restarting）。
# shellcheck source=deploy/cloud/lib-certs.sh
. "$CLOUD_DIR/lib-certs.sh"
case "$(yx_selfsign_wildcard_cert caddy/certs)" in
  created) echo "  证书已生成（825 天；浏览器首访需点一次「继续」）" ;;
  present) echo "  已存在，跳过（强制重签：rm caddy/certs/wildcard.* 后重跑）" ;;
  incomplete) fail "证书半残留（caddy/certs 只有一份有效，详见上方 lib-certs 输出）——已拒绝覆盖；人工核实缺失原因后，恢复缺失那份或确认两份都可以重签再 rm 掉现存那份重跑" ;;
  *)       fail "openssl 证书生成失败" ;;
esac

# ── 2. runsc 检查 ─────────────────────────────────────────────────────────
step "2/7 检查 gVisor runsc"
# capture-first 无 SIGPIPE 竞态；docker info 失败与「没有 runsc」分开报错
#（2026-12-22 staging 排练发现 #10，见 lib-runsc.sh 头注）。
# shellcheck source=deploy/cloud/lib-runsc.sh
. "$CLOUD_DIR/lib-runsc.sh"
check_runsc_registered || {
  rc=$?
  [ "$rc" = 1 ] && fail "docker 守护进程不可达（诊断见上方）——与 runsc 未注册是两回事，先恢复 docker"
  fail "runsc 未注册到 Docker（见 docs/deploy/spike-03-report.md 的安装步骤）"
}
echo "  runsc registered"

# ── 3.1 实例镜像（按内容缓存；构建约 7 分钟）──────────────────────────────
INSTANCE_IMAGE="yx-harness:$YX_TAG"
step "3/8 实例镜像 $INSTANCE_IMAGE"
# 每次按内容缓存构建，确保管理清单与本次实例镜像来自同一批输出。
docker build -f "$REPO_ROOT/deploy/images/harness/Dockerfile" -t "$INSTANCE_IMAGE" \
  --platform "${YX_TARGET_PLATFORM:-linux/amd64}" \
  --build-arg YX_REVISION="$YX_REVISION" "$REPO_ROOT" \
  || fail "实例镜像构建失败"
export YX_INSTANCE_IMAGE="$INSTANCE_IMAGE"

# ── 4. 构建服务镜像并起栈 ────────────────────────────────────────────────
# 一方服务镜像全部由 compose 构建，标签统一 yx-*:$YX_TAG（compose 插值），
# revision 经 build arg 写进各 Dockerfile 的 OCI label。
step "4/8 构建并启动 compose 栈"
# litellm 镜像选择（在任何 compose up 之前定好）：ghcr 官方优先；云上拉不动时
# 用 PyPI 本地构建的 yx-litellm:cloud。选择结果经环境变量 YX_LITELLM_IMAGE 传给
# compose 插值——不再 sed -i 就地改写 compose 文件（默认链见 docker-compose.yml）。
export YX_LITELLM_IMAGE="ghcr.io/berriai/litellm:main-stable"
if docker image inspect ghcr.io/berriai/litellm:main-stable >/dev/null 2>&1; then
  echo "  litellm: ghcr 官方镜像"
elif docker image inspect yx-litellm:cloud >/dev/null 2>&1; then
  echo "  litellm: yx-litellm:cloud（PyPI 构建兜底，本机已有）"
  export YX_LITELLM_IMAGE="yx-litellm:cloud"
elif docker pull ghcr.io/berriai/litellm:main-stable; then
  echo "  litellm: ghcr 拉取完成"
elif docker build -f "$REPO_ROOT/deploy/gateway/Dockerfile.cloud" -t yx-litellm:cloud \
      --label "org.opencontainers.image.revision=$YX_REVISION" "$REPO_ROOT/deploy/gateway"; then
  echo "  litellm: yx-litellm:cloud（PyPI 构建兜底，本次构建）"
  export YX_LITELLM_IMAGE="yx-litellm:cloud"
else
  fail "litellm 镜像既拉不到也构建失败"
fi

# ── 4.1 发布清单落盘（2026-12-21 工作包 1-3，与 1-1 对齐版）────────────────
# compose 的镜像字段全部是 ${YX_*_IMAGE:?} 插值，唯一来源是这里写出的
# release-manifest.env（服务器本地生成物，不进 git——理由见 README「发布清单」）。
# 必须在任何 $COMPOSE 调用之前写好，否则 compose 连 config 都渲染不出来。
# 与 1-1 的对齐：全部一方镜像的标签就是 $YX_TAG（<短SHA8>-<平台>，build-provenance
# 门禁保证干净且已推送）——清单不再引入第二套标签机制，也没有「外部发布链保留
# 旧值」（1-1 起 study-press/photo-deck/browser 都由本脚本 compose 批次构建）。
# 回滚不再靠编辑清单：按 README「按提交号回滚」checkout 旧提交重跑 deploy.sh，
# 清单随该提交自然重新生成。
cat > "$MANIFEST" <<EOF_MANIFEST
# 发布清单：deploy.sh 生成，勿手改；不进 git。
# 标签 = 本次提交的批次标签（YX_TAG，build-provenance 门禁保证可追溯）。
# 重新生成：重跑 deploy.sh。回滚：checkout 旧提交后重跑 deploy.sh（README 有步骤）。
# A5 试点渲染镜像（YX_A5_RENDERER_IMAGE）不在此：激活试点时配在 .env 里
#（清单不含该键，.env 的值自然生效）；A5 镜像钉 YX_A5_*_IMAGE 同理。
YX_LITELLM_IMAGE=${YX_LITELLM_IMAGE}
YX_SPAWNER_IMAGE=yx-spawner:${YX_TAG}
YX_RADAR_IMAGE=yx-radar:${YX_TAG}
YX_GATEWAY_FRONT_IMAGE=yx-gateway-front:${YX_TAG}
YX_WEB_PROXY_IMAGE=yx-web-proxy:${YX_TAG}
YX_BROWSER_IMAGE=yx-browser:${YX_TAG}
YX_STUDY_BACKEND_IMAGE=yx-study-backend:${YX_TAG}
YX_STUDY_PRESS_IMAGE=yx-study-press:${YX_TAG}
YX_PHOTO_DECK_IMAGE=yx-photo-deck:${YX_TAG}
YX_DOCKER_PROXY_IMAGE=yx-docker-api-proxy:${YX_TAG}
EOF_MANIFEST
chmod 0644 "$MANIFEST"
echo "  发布清单已写入（批次标签 ${YX_TAG}）"
# A5 派生与校验（2026-12-21 第三轮评审返修）：密钥目录 bind 源按总开关
# 状态派生写进清单（关=占位、开=校验过的真实目录）；同时校验开关真值、
# COMPOSE_PROFILES 一致性与镜像钉存在性。任何部署路径都必须过这道门，
# 不能只靠激活时手工跑一次。
bash "$CLOUD_DIR/write-release-manifest.sh" "$CLOUD_DIR"   || fail "A5 派生/校验未通过（见上方 FAIL 行），已停止部署"
# spawner 镜像需要 docker CLI 二进制（客户端版本与 daemon 一致；
# download.docker.com 云上不稳定，见 services/spawner/Dockerfile 头注）。
# 跨架构开关语义与 staging-up.sh 逐字一致（2026-12-22 staging 排练发现 #9）：
# YX_DOCKER_CLI_BINARY 显式指定一个目标架构的静态 docker CLI；未设时默认用
# 宿主机的 CLI——要求宿主与目标镜像同架构（生产 amd64 服务器天然满足，
# 不设时行为与旧版逐字节相同）。显式指向不存在的文件在这里明确失败，
# 而不是让 compose build 在几小时后才发现 COPY 缺失。
if [ -n "${YX_DOCKER_CLI_BINARY:-}" ]; then
  [ -f "${YX_DOCKER_CLI_BINARY}" ] || fail "YX_DOCKER_CLI_BINARY 指向的文件不存在：${YX_DOCKER_CLI_BINARY}（跨架构验证场景需要一个目标架构的静态 docker CLI；不设则用宿主机 CLI）"
  cp "${YX_DOCKER_CLI_BINARY}" "$REPO_ROOT/services/spawner/docker-cli-binary"
else
  cp "$(command -v docker)" "$REPO_ROOT/services/spawner/docker-cli-binary"
fi
trap 'rm -f "$REPO_ROOT/services/spawner/docker-cli-binary"' EXIT
# 镜像钉与批次构建（评审 P1-2）：compose 把 image: 解析结果当构建产物的标签，
# 若直接 build 带钉的服务，钉标签会被当前批次内容原地覆盖（digest 钉则
# 「build tag cannot contain a digest」直接失败）。钉的语义是「试点只用经验证
# 的镜像」——所以带钉服务从构建清单里剔除：它们不参与本批次构建，up 时直接
# 采用钉（write-release-manifest.sh 已在上方保证钉在 docker 本地存在，up 不会
# 触发隐式构建）。构建清单的计算是 write-release-manifest.sh 的
# --print-build-list 模式（单一事实源，测试覆盖）。
pin_of() {
  if [ "${!1+x}" = "x" ]; then printf '%s' "${!1}"; return 0; fi
  grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2- || true
}
PIN_SPAWNER=$(pin_of YX_A5_SPAWNER_IMAGE)
PIN_GATEWAY=$(pin_of YX_A5_GATEWAY_IMAGE)
PIN_BACKEND=$(pin_of YX_A5_STUDY_BACKEND_IMAGE)
BUILD_LIST=$(bash "$CLOUD_DIR/write-release-manifest.sh" --print-build-list "$CLOUD_DIR")   || fail "构建清单计算失败"
[ -n "$PIN_SPAWNER" ] && echo "  spawner 带镜像钉（$PIN_SPAWNER），跳过批次构建"
[ -n "$PIN_GATEWAY" ] && echo "  gateway-front 带镜像钉（$PIN_GATEWAY），跳过批次构建"
[ -n "$PIN_BACKEND" ] && echo "  study-backend 带镜像钉（$PIN_BACKEND），跳过批次构建"
# shellcheck disable=SC2086
$COMPOSE build $BUILD_LIST || fail "服务镜像构建失败"
# 实例与「spawner 实际将采用的那个镜像」做插件清单一致性核对——钉在场时
# 试点钉本应就是与实例镜像同批验证的那枚（一致性校验照跑不误）。
SPAWNER_EFFECTIVE=${PIN_SPAWNER:-"yx-spawner:$YX_TAG"}
sh "$REPO_ROOT/deploy/images/harness/verify-inventory.sh" "$INSTANCE_IMAGE" "$SPAWNER_EFFECTIVE" || fail "实例和管理台插件清单校验失败"
rm -f "$REPO_ROOT/services/spawner/docker-cli-binary"
$COMPOSE up -d --wait litellm-pg spawner-pg redis mock-upstream 2>/dev/null || \
  $COMPOSE up -d litellm-pg spawner-pg redis mock-upstream
# litellm 官方镜像缺 healthcheck 定义，单独等
$COMPOSE up -d litellm
echo "  等待 litellm 就绪…"
for i in $(seq 1 90); do
  if curl -fsS -o /dev/null -H "Authorization: Bearer $(grep -E '^LITELLM_MASTER_KEY=' .env | tail -1 | cut -d= -f2)" \
      http://127.0.0.1:9511/health/readiness 2>/dev/null; then
    echo "  litellm ready"; break
  fi
  [ "$i" = "90" ] && fail "litellm 90 秒未就绪（日志：docker logs yx-cloud-litellm-1）"
  sleep 2
done
UP_LIST="gateway-front study-backend browser web-proxy photo-deck study-press spawner caddy"
if [ -n "$PIN_BACKEND" ] || [ -n "$PIN_GATEWAY" ] || [ -n "$PIN_SPAWNER" ]; then
  echo "  注意：带钉服务不参与构建，up 直接采用钉镜像（已在上游校验在场）"
fi
if [ -n "$(pin_of YX_A5_PILOT_ON)" ]; then
  # 试点激活态：两个 a5 服务随全量 up 一起起（profile 经 .env 的
  # COMPOSE_PROFILES 生效；a5-renderer 对 a5-volume-init 的 depends_on
  # 保证属主修正先于 worker 启动，不需要激活手册里的手工两步）。
  UP_LIST="$UP_LIST a5-volume-init a5-renderer"
  echo "  试点激活态：a5-volume-init / a5-renderer 随栈启动"
fi
# shellcheck disable=SC2086
$COMPOSE up -d $UP_LIST

# ── 5. 数据库迁移（幂等）──────────────────────────────────────────────────
step "5/8 Spawner 数据库迁移"
# 用 compose run 起一次性容器执行：完整 environment（含必填的
# YX_PUBLIC_BASE_URL/YX_GATEWAY_MODE/YX_INSTANCE_NETWORK/平台分发令牌）天然就位，
# 也不依赖「spawner 已成功启动」——新代码可能依赖新表，启动时会直接退出。
# ⚠️ spawner 在 tenant-net 上有固定 IP（172.32.40.2），一次性容器不能再占同一
# 地址（实测 "Address already in use"）；迁移本身不需要 spawner 进程，先停它。
$COMPOSE stop -t 10 spawner >/dev/null 2>&1 || true
$COMPOSE run --rm --no-deps -T spawner node_modules/.bin/tsx src/migrate-cli.ts || fail "迁移失败"
# 迁移完成后确保 spawner 用新镜像/新 schema 起来。
$COMPOSE up -d spawner || fail "spawner 启动失败"

# ── 6. nftables 出站白名单 ────────────────────────────────────────────────
step "6/8 应用 nftables 租户隔离规则"
"$REPO_ROOT/deploy/security/scripts/apply-tenant-egress.sh" \
  --network yx-tenant-net \
  --spawner yx-cloud-spawner-1 \
  --gateway yx-cloud-gateway-front-1 \
  --study yx-cloud-study-backend-1 \
  --search yx-cloud-web-proxy-1 \
  --browser yx-cloud-browser-1 || fail "nftables 应用失败"

# ── 7. 状态汇报 ───────────────────────────────────────────────────────────
step "7/8 状态"
docker ps --filter "name=yx-cloud" --format "  {{.Names}}\t{{.Status}}"
echo
echo "  入口:  $(grep -E '^YX_PUBLIC_BASE_URL=' .env | tail -1 | cut -d= -f2)"
echo "  下一步: ./smoke.sh  （全链路冒烟）"
echo "  生成邀请码: ./invite.sh --note 张三 --days 7"
