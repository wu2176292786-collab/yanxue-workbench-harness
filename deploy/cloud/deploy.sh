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

COMPOSE="docker compose -f docker-compose.yml --env-file .env"

fail() { echo "[deploy] FAIL: $*" >&2; exit 1; }
step() { echo; echo "==[deploy]== $*"; }

if [ "${1:-}" = "--a5-pilot" ]; then
  fail "--a5-pilot 仅供 prepare-proof-env.py 准备密钥使用，试点请按 README 单独部署"
fi
[ -f .env ] || fail ".env 不存在，请先按 README 创建并填写部署配置"
[ "$(uname -s)" = "Linux" ] || fail "本脚本只能在云服务器（Linux）上执行"
[ "$(id -u)" -eq 0 ] || fail "需要 root（seccomp 安装 / nftables）"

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
for token_name in YX_BROWSER_TOKEN YX_BROWSER_PROXY_TOKEN; do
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
mkdir -p caddy/certs
if [ ! -s caddy/certs/wildcard.crt ] || [ ! -s caddy/certs/wildcard.key ]; then
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout caddy/certs/wildcard.key -out caddy/certs/wildcard.crt \
    -days 825 -subj "/CN=anxinban.art" \
    -addext "subjectAltName=DNS:anxinban.art,DNS:*.anxinban.art" 2>/dev/null \
    || fail "openssl 证书生成失败"
  chmod 0644 caddy/certs/wildcard.crt
  chmod 0600 caddy/certs/wildcard.key
  echo "  证书已生成（825 天；浏览器首访需点一次「继续」）"
else
  echo "  已存在，跳过（强制重签：rm caddy/certs/wildcard.* 后重跑）"
fi

# ── 2. runsc 检查 ─────────────────────────────────────────────────────────
step "2/7 检查 gVisor runsc"
if ! docker info 2>/dev/null | grep -q runsc; then
  fail "runsc 未注册到 Docker（见 docs/deploy/spike-03-report.md 的安装步骤）"
fi
echo "  runsc registered"

# ── 3. 实例镜像（amd64，按内容缓存；构建约 7 分钟）────────────────────────
# grep 无匹配会在 pipefail 下提前退出，导致默认标签失效。环境覆盖顺序同 Compose。
INSTANCE_IMAGE="${YX_INSTANCE_IMAGE:-$(sed -n 's/^YX_INSTANCE_IMAGE=//p' .env | tail -1)}"
INSTANCE_IMAGE="${INSTANCE_IMAGE:-yx-harness:cloud-amd64}"
step "3/7 实例镜像 $INSTANCE_IMAGE"
# 每次按内容缓存构建，确保管理清单与本次实例镜像来自同一批输出。
docker build -f "$REPO_ROOT/deploy/images/harness/Dockerfile" -t "$INSTANCE_IMAGE" "$REPO_ROOT" \
  || fail "实例镜像构建失败"
export YX_INSTANCE_IMAGE="$INSTANCE_IMAGE"

# ── 3.1 浏览器镜像（Chromium；首次构建约 5–10 分钟）──────────────────────
BROWSER_IMAGE="yx-browser:20261205"
step "3.1/8 浏览器镜像 $BROWSER_IMAGE"
if docker image inspect "$BROWSER_IMAGE" >/dev/null 2>&1 && [ "${BUILD_BROWSER:-0}" != "1" ]; then
  echo "  已存在，跳过构建（强制重建：BUILD_BROWSER=1 ./deploy.sh）"
else
  echo "  构建中（Debian Chromium + puppeteer-core）…"
  docker build -f "$REPO_ROOT/services/browser/Dockerfile" -t "$BROWSER_IMAGE" "$REPO_ROOT/services" \
    || fail "浏览器镜像构建失败"
fi

# ── 4. 构建服务镜像并起栈 ────────────────────────────────────────────────
step "4/8 构建并启动 compose 栈"
# spawner 镜像需要宿主机 docker CLI 二进制（客户端版本与 daemon 一致；
# download.docker.com 云上不稳定，见 services/spawner/Dockerfile 头注）。
cp "$(command -v docker)" "$REPO_ROOT/services/spawner/docker-cli-binary"
trap 'rm -f "$REPO_ROOT/services/spawner/docker-cli-binary"' EXIT
$COMPOSE build spawner study-backend gateway-front web-proxy || fail "服务镜像构建失败"
sh "$REPO_ROOT/deploy/images/harness/verify-inventory.sh" "$INSTANCE_IMAGE" yx-spawner:wave2 || fail "实例和管理台插件清单校验失败"
rm -f "$REPO_ROOT/services/spawner/docker-cli-binary"
$COMPOSE up -d --wait litellm-pg spawner-pg redis mock-upstream 2>/dev/null || \
  $COMPOSE up -d litellm-pg spawner-pg redis mock-upstream
# litellm 镜像：ghcr 官方优先；云上拉不动时用 PyPI 本地构建的 yx-litellm:cloud
if docker image inspect ghcr.io/berriai/litellm:main-stable >/dev/null 2>&1; then
  echo "  litellm: ghcr 官方镜像"
elif docker image inspect yx-litellm:cloud >/dev/null 2>&1; then
  echo "  litellm: yx-litellm:cloud（PyPI 构建兜底）"
  sed -i 's|image: ghcr.io/berriai/litellm:main-stable|image: yx-litellm:cloud|' docker-compose.yml
elif docker pull ghcr.io/berriai/litellm:main-stable; then
  echo "  litellm: ghcr 拉取完成"
elif docker build -f "$REPO_ROOT/deploy/gateway/Dockerfile.cloud" -t yx-litellm:cloud "$REPO_ROOT/deploy/gateway"; then
  sed -i 's|image: ghcr.io/berriai/litellm:main-stable|image: yx-litellm:cloud|' docker-compose.yml
else
  fail "litellm 镜像既拉不到也构建失败"
fi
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
$COMPOSE up -d gateway-front study-backend browser web-proxy spawner caddy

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
