#!/usr/bin/env bash
# 预发环境（staging）起栈（在云服务器的仓库副本里执行）。
#
#   cd /root/yx-workbench-cloud/deploy/cloud
#   bash staging-up.sh              # 起/更新预发栈（镜像已构建时用）
#   bash staging-up.sh --init       # 首次：生成 .env.staging 与宿主配置树
#   bash staging-up.sh --build      # 按提交号构建镜像（与生产同源）后起栈
#
# 这是什么（docs/plans/2026-12-21-architecture-hardening.md 问题 4，工作包 1-5）：
#   预发是同一台机上的第二个 compose 项目（yx-staging），与生产（yx-cloud）
#   同时运行互不影响——隔离面全部来自 compose 插值变量（base 文件不加 overlay、
#   无第二份 compose），默认值与生产逐字节一致，预发用 .env.staging 偏移：
#     端口段     9500/443/9511 → 127.0.0.1:19500/19443/19511（不绑公网）
#     网络名     yx-*-net → yx-staging-*-net（compose project 前缀不自动作用于
#                显式命名网络，全靠插值；tenant-net 另换子网 172.32.41.0/24）
#     卷名       命名卷自动带项目前缀（yx-staging_*），与 yx-cloud_* 天然隔离
#     宿主配置   /etc/yx → $YX_STAGING_HOST_ROOT/etc（预发自备 mock 上游密钥，
#                绝不读生产的 provider-upstream.env / minimax.env / tokenfree.env）
#     密钥/DB    .env.staging 独立随机生成，spawner-pg/litellm-pg 是独立卷
#   镜像来源：与生产同一份 release-manifest.env——预发验证的就是生产将跑的镜像。
#
# 零费用保证：staging-up.sh 写出的 provider-upstream.env 永远是 mock 值
# （http://mock-upstream:18899/v1 + mock-upstream-key），且脚本不接受任何
# 覆盖参数——配置面（.env.staging / 宿主配置树 / mock 上游）没有真实上游
# 密钥的输入路径。
#
# ⚠️ 安全边界实话：这【不等于】预发是安全隔离边界。预发与生产挂同一个
# /var/run/docker.sock——拿到预发 spawner 的执行权等于拿到宿主 root 等价
# 能力，对生产容器/密钥卷为所欲为。docker.sock 这条宿主通道的残余风险待
# 批次 4 问题 2-2（socket proxy / rootless）收口；在此之前预发机器的信任
# 等级 = 生产机器，不要用预发验证不可信代码。详见 README「预发环境」节首。
#
# 有意不做（README「预发环境」一节有完整清单）：
#   - nftables 二层白名单：表名 bridge yx_tenant 全局唯一，预发应用会覆盖生产
#     的规则（deploy/security 目录，不在本工作包范围，记为范围外问题）。
#     预发的实例互访隔离只有 internal 网络一层；smoke 的二层用例用 --skip-l2。
#   - DNS/证书：复用生产同域名的自签证书（只读共享），curl -k + --resolve 访问。
#   - A5 付费试点：预发不承载付费路径验证（总开关不入 .env.staging）。

set +x  # 即使调用方开启跟踪也不输出密钥
set -euo pipefail

CLOUD_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$CLOUD_DIR/../.." && pwd)"
cd "$CLOUD_DIR"

fail() { echo "[staging-up] FAIL: $*" >&2; exit 1; }
step() { echo; echo "==[staging-up]== $*"; }

PROJECT=yx-staging
ENV_FILE=.env.staging
HOST_ROOT_DEFAULT=/var/lib/yx-staging
# 验证叠加层（YX_STAGING_COMPOSE_EXTRA，可选单个 compose 文件路径）：
# 跨架构验证机等场景需要在不改变 base 文件的前提下做平台微调（如 arm64 验证机
# 上把 amd64-only 的服务单独钉平台）。生产/常规预发不使用——base 的
# YX_TARGET_PLATFORM 默认 linux/amd64 已经是全部真相。仅验证用途。
EXTRA_COMPOSE_ARGS=""
if [ -n "${YX_STAGING_COMPOSE_EXTRA:-}" ]; then
  [ -f "${YX_STAGING_COMPOSE_EXTRA}" ] || fail "YX_STAGING_COMPOSE_EXTRA 指向的文件不存在：${YX_STAGING_COMPOSE_EXTRA}"
  EXTRA_COMPOSE_ARGS="-f ${YX_STAGING_COMPOSE_EXTRA}"
  echo "[staging-up] 验证叠加层生效：${YX_STAGING_COMPOSE_EXTRA}（非生产路径）"
fi
# 预发 compose 唯一调用通道（staging-env-guard.sh）：
#   - 每次调用前 env -u 屏蔽全部继承的 YX_* shell 变量——operator 环境残留/
#     误 export 的生产值无法击穿 --env-file（PR #33 返修 P1-2 实证路径）；
#   - 白名单旋钮（平台/镜像标签/超时等不触碰隔离边界的构建参数）原样透传。
# shellcheck source=deploy/cloud/staging-env-guard.sh
. "$CLOUD_DIR/staging-env-guard.sh"
STAGING_COMPOSE_EXTRA_ARGS="$EXTRA_COMPOSE_ARGS"

MODE=up
for arg in "$@"; do
  case "$arg" in
    --init) MODE=init ;;
    --build) MODE=build ;;
    *) fail "未知参数：$arg（支持 --init / --build）" ;;
  esac
done

command -v docker >/dev/null 2>&1 || fail "docker 不可用"
docker compose version >/dev/null 2>&1 || fail "docker compose（v2）不可用"

# ── .env.staging 与宿主配置树初始化（幂等，密钥只填缺失项）────────────────
# 宿主配置树根目录可用环境变量覆盖（本机验证用）：YX_STAGING_HOST_ROOT。
# 该覆盖值同时写进 .env.staging 的 YX_HOST_ETC 等变量，保持一处来源。
HOST_ROOT="${YX_STAGING_HOST_ROOT:-$HOST_ROOT_DEFAULT}"
# fail-closed（PR #33 返修 P1-2）：宿主配置树根必须含 yx-staging 路径段——
# 指到 /etc、/ 或生产树形状的路径直接拒绝，宁可不起栈也不能把 mock 密钥
# 写进生产目录或把预发挂上生产配置。
case "$HOST_ROOT" in
  *yx-staging*) ;;
  *) fail "宿主配置树根 $HOST_ROOT 不含 yx-staging 字样——拒绝继续（用默认 /var/lib/yx-staging 或含 yx-staging 的验证目录）" ;;
esac

gen_hex() { openssl rand -hex 32; }
env_set() {
  # env_set <key> <value> —— 缺失或空值才写入，已有值保留（密钥不轮换）。
  local key="$1" val="$2"
  if grep -q "^${key}=.\\+" "$ENV_FILE" 2>/dev/null; then return 0; fi
  env_force "$key" "$val"
}
env_force() {
  # env_force <key> <value> —— 无条件覆盖：隔离变量专用（PR #33 返修 P1-2）。
  # .env.staging 里的既有值不管是不是手改/误复制的生产值，一律回到预发偏移。
  local key="$1" val="$2"
  if grep -q "^${key}=" "$ENV_FILE" 2>/dev/null; then
    sed -i.bak -e "s|^${key}=.*|${key}=${val}|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  else
    printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
  fi
}

init_env() {
  if [ ! -f "$ENV_FILE" ]; then
    {
      echo "# 预发环境配置（staging-up.sh --init 生成；.env.staging 已在 .gitignore）"
      echo "# 密钥独立随机生成，与生产 .env 无关。重新生成缺失项：bash staging-up.sh --init"
      echo ""
    } > "$ENV_FILE"
    chmod 0600 "$ENV_FILE"
  fi
  # 密钥（全部随机独立，不复制生产）
  env_set YX_SPAWNER_PG_PASSWORD "$(gen_hex)"
  env_set YX_LITELLM_PG_PASSWORD "$(gen_hex)"
  env_set YX_REDIS_PASSWORD "$(gen_hex)"
  env_set LITELLM_MASTER_KEY "sk-$(openssl rand -hex 16 | tr -d '\n')"
  env_set YX_SESSION_SECRET "$(gen_hex)"
  env_set YX_TENANT_TOKEN_SECRET "$(gen_hex)"
  env_set YX_BROWSER_PROOF_KEY "$(gen_hex)"
  env_set YX_PLATFORM_CONFIG_TOKEN "$(gen_hex)"
  env_set YX_BROWSER_TOKEN "$(gen_hex)"
  env_set YX_BROWSER_PROXY_TOKEN "$(gen_hex)"
  env_set YX_DECK_INTERNAL_SECRET "$(gen_hex)"
  env_set YX_USD_PER_CNY "0.1390"
  # 雷达默认 0：预发不接入真实数据源，额度关门双保险
  env_set YX_RADAR_DAILY_CALL_LIMIT "0"
  env_set YX_RADAR_DAILY_COIN_LIMIT "0"
  # ── 隔离偏移（本文件存在的全部理由）：env_force 无条件覆盖——手改 .env.staging、
  # 复制生产 .env、上次运行残留一律回到预发偏移值（PR #33 返修 P1-2：env_set 的
  # 「非空保留」让 YX_HOST_ETC=/etc/yx 可存活，预发会真的去读生产密钥树）。
  # 密钥保留 env_set 缺失才写：它们不是成本面（成本密钥在宿主树
  # provider-upstream.env，每次 up 强制重写为 mock）。
  env_force YX_NET_PREFIX "yx-staging"
  env_force YX_TENANT_IPBASE "172.32.41"
  env_force YX_CADDY_PORTMAP "127.0.0.1:19500:9500"
  env_force YX_CADDY_RELAY_PORTMAP "127.0.0.1:19443:9500"
  env_force YX_LITELLM_ADMIN_PORT "19511"
  env_force YX_INSTANCE_PUBLIC_PORT "19500"
  env_force YX_LITELLM_CONTAINER_NAME "yx-staging-litellm-1"
  env_force YX_HOST_ETC "${HOST_ROOT}/etc"
  env_force YX_HOST_INSPIRATION "${HOST_ROOT}/inspiration-mirror"
  env_force YX_HOST_GATEWAY_DIR "${HOST_ROOT}/gateway"
  # 实例归属（P0）：预发 spawner 对账只许清理 yx-staging 的实例容器。
  env_force YX_INSTANCE_OWNER "yx-staging"
  # 预发规模：预热池关掉（省内存），实例上限调低——验证不需要容量。
  env_force YX_PREWARM_SIZE "0"
  env_force YX_MAX_INSTANCES "4"
  chmod 0600 "$ENV_FILE"
}

init_host_tree() {
  step "宿主配置树 ${HOST_ROOT}/etc（mock 上游密钥，零费用）"
  mkdir -p "${HOST_ROOT}/etc/agent-config/keys" "${HOST_ROOT}/etc/agent-config/plugins" \
           "${HOST_ROOT}/inspiration-mirror" "${HOST_ROOT}/gateway" 2>/dev/null \
    || fail "无法创建 ${HOST_ROOT}（用 root/sudo，或设 YX_STAGING_HOST_ROOT 到可写目录）"
  chmod 0755 "${HOST_ROOT}/etc/agent-config"
  chmod 0700 "${HOST_ROOT}/etc/agent-config/keys" "${HOST_ROOT}/etc/agent-config/plugins"
  # mock 上游密钥是唯一形态——预发设计上没有真实上游密钥的输入路径。
  # rm -f 先行：上次写入是 0400，直接重定向会 permission denied（幂等返修）。
  rm -f "${HOST_ROOT}/etc/provider-upstream.env"
  cat > "${HOST_ROOT}/etc/provider-upstream.env" <<'EOF'
MINIMAX_API_BASE=http://mock-upstream:18899/v1
MINIMAX_API_KEY=mock-upstream-key
MINIMAX_BACKUP_API_BASE=http://mock-upstream:18899/v1
MINIMAX_BACKUP_API_KEY=mock-upstream-key
IMAGE_API_BASE=http://mock-upstream:18899/v1
IMAGE_API_KEY=mock-upstream-key
IMAGE_BACKUP_API_BASE=http://mock-upstream:18899/v1
IMAGE_BACKUP_API_KEY=mock-upstream-key
EOF
  chmod 0400 "${HOST_ROOT}/etc/provider-upstream.env"
  # 搜索上游为空：web-proxy 搜索接口如实 503，零费用零外呼。
  rm -f "${HOST_ROOT}/etc/search-upstream.env"
  printf 'DEEPSEEK_API_KEY=\n' > "${HOST_ROOT}/etc/search-upstream.env"
  chmod 0400 "${HOST_ROOT}/etc/search-upstream.env"
  # LiteLLM Dashboard 账号（预发排障用）
  if [ ! -s "${HOST_ROOT}/etc/litellm-ui.env" ]; then
    UI_PASS="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)"
    printf 'UI_USERNAME=ops-admin\nUI_PASSWORD=%s\n' "$UI_PASS" > "${HOST_ROOT}/etc/litellm-ui.env"
    chmod 0400 "${HOST_ROOT}/etc/litellm-ui.env"
  fi
  # seccomp profile：实例创建时 docker CLI 从容器内读宿主机同路径文件。
  install -m 0644 "$REPO_ROOT/deploy/security/seccomp-bwrap.json" "${HOST_ROOT}/etc/seccomp-bwrap.json"
  # gateway 目录副本：spawner 的定价双写目标是这个目录里的 litellm-config.yaml
  #（rw 挂载），litellm 容器也只读挂这副（PR #33 返修 P2-2）——预发管理台
  # 改价写副本、重启 litellm 后真的生效，仓库/生产副本不被改。
  # 只在缺失时播种：预发副本是「可改状态」，重跑 up 不得覆盖管理台的改价。
  [ -f "${HOST_ROOT}/gateway/litellm-config.yaml" ] || \
    cp -p "$REPO_ROOT/deploy/gateway/litellm-config.yaml" "${HOST_ROOT}/gateway/litellm-config.yaml" 2>/dev/null || true
  [ -d "${HOST_ROOT}/gateway/hooks" ] || \
    cp -pr "$REPO_ROOT/deploy/gateway/hooks" "${HOST_ROOT}/gateway/hooks" 2>/dev/null || true
  echo "  mock 密钥树就绪（provider-upstream/search-upstream/litellm-ui/seccomp/gateway 副本）"
}

init_env
init_host_tree
# 浏览器证明密钥校验与补齐（与生产同一道门；只补缺失项）
python3 -I -B "$CLOUD_DIR/prepare-proof-env.py" "$ENV_FILE" \
  || fail "浏览器证明配置未通过（详见上方输出）"
echo "[staging-up] .env.staging 与宿主配置树就绪"

if [ "$MODE" = "init" ]; then
  echo "[staging-up] --init 完成。下一步：bash staging-up.sh --build（首次）或 bash staging-up.sh"
  exit 0
fi

# ── 构建（--build）：与生产同源——同一提交号批次标签，同一份 release-manifest ──
# 不在本脚本里重复写清单逻辑：deploy.sh 是唯一生产链。这里的构建是 deploy.sh
# 构建段的预发镜像（同一批标签），用于「先预发验证再生产」的工作流。
if [ "$MODE" = "build" ]; then
  step "按提交号构建镜像（批次标签与生产同一机制）"
  unset YX_TAG YX_REVISION
  if ! prov="$("$REPO_ROOT/deploy/cloud/build-provenance.sh" "$REPO_ROOT")"; then
    fail "构建溯源检查未通过（脏工作树或未推送提交）"
  fi
  eval "$prov"
  export YX_TAG YX_REVISION
  echo "  批次标签 yx-*:${YX_TAG}"
  bash "$REPO_ROOT/deploy/cloud/seeds/verify.sh" "$REPO_ROOT" \
    || fail "构建种子校验未通过"

  INSTANCE_IMAGE="yx-harness:$YX_TAG"
  step "实例镜像 $INSTANCE_IMAGE"
  docker build -f "$REPO_ROOT/deploy/images/harness/Dockerfile" -t "$INSTANCE_IMAGE" \
    --platform "${YX_TARGET_PLATFORM:-linux/amd64}" \
    --build-arg YX_REVISION="$YX_REVISION" "$REPO_ROOT" || fail "实例镜像构建失败"
  export YX_INSTANCE_IMAGE="$INSTANCE_IMAGE"

  export YX_LITELLM_IMAGE="ghcr.io/berriai/litellm:main-stable"
  if docker image inspect ghcr.io/berriai/litellm:main-stable >/dev/null 2>&1; then
    echo "  litellm: ghcr 官方镜像（本机已有）"
  elif docker pull ghcr.io/berriai/litellm:main-stable; then
    echo "  litellm: ghcr 拉取完成"
  else
    fail "litellm 镜像拉取失败（预发不做 PyPI 兜底构建——需要时先跑 deploy.sh 或手工构建 yx-litellm:cloud 并改 release-manifest.env）"
  fi

  step "发布清单（与生产同一文件：预发验证的就是生产将跑的）"
  cat > release-manifest.env <<EOF_MANIFEST
# 发布清单：staging-up.sh --build 生成（与 deploy.sh 同一格式），勿手改；不进 git。
YX_LITELLM_IMAGE=${YX_LITELLM_IMAGE}
YX_SPAWNER_IMAGE=yx-spawner:${YX_TAG}
YX_GATEWAY_FRONT_IMAGE=yx-gateway-front:${YX_TAG}
YX_WEB_PROXY_IMAGE=yx-web-proxy:${YX_TAG}
YX_BROWSER_IMAGE=yx-browser:${YX_TAG}
YX_STUDY_BACKEND_IMAGE=yx-study-backend:${YX_TAG}
YX_STUDY_PRESS_IMAGE=yx-study-press:${YX_TAG}
YX_PHOTO_DECK_IMAGE=yx-photo-deck:${YX_TAG}
EOF_MANIFEST
  chmod 0644 release-manifest.env
  # A5 派生校验（按 .env 的生产配置；预发默认态 = 关闭态派生，与生产默认一致）
  bash "$CLOUD_DIR/write-release-manifest.sh" "$CLOUD_DIR" \
    || fail "write-release-manifest 校验未通过"
  # spawner 镜像需要 docker CLI 二进制（services/spawner/Dockerfile COPY 进镜像，
  # 实例创建是 docker CLI 驱动）。默认用宿主机的 CLI——要求宿主与目标镜像同架构
  #（生产 amd64 服务器天然满足）。跨架构验证场景（如 arm64 宿主机构建 amd64
  # 镜像）用 YX_DOCKER_CLI_BINARY 显式指定一个目标架构的静态 docker CLI。
  if [ -n "${YX_DOCKER_CLI_BINARY:-}" ]; then
    cp "${YX_DOCKER_CLI_BINARY}" "$REPO_ROOT/services/spawner/docker-cli-binary"
  else
    cp "$(command -v docker)" "$REPO_ROOT/services/spawner/docker-cli-binary"
  fi
  trap 'rm -f "$REPO_ROOT/services/spawner/docker-cli-binary"' EXIT
  # 预发不承载 A5 试点：构建清单固定为无钉全集（试点钉只可能出现于生产 .env，
  # 而预发验证的是默认链；带钉服务在生产由 deploy.sh 处理）。
  BUILD_LIST="web-proxy browser photo-deck study-press spawner gateway-front study-backend"
  # shellcheck disable=SC2086
  compose_isolated build $BUILD_LIST || fail "服务镜像构建失败"
  sh "$REPO_ROOT/deploy/images/harness/verify-inventory.sh" "$INSTANCE_IMAGE" "yx-spawner:$YX_TAG" \
    || fail "实例和管理台插件清单校验失败"
  rm -f "$REPO_ROOT/services/spawner/docker-cli-binary"
  echo "$INSTANCE_IMAGE" > staging-up.last-instance-image
fi

# 实例镜像标签（spawner 创建实例时用）：优先调用方环境变量；其次上次构建记录；
# 否则 compose 字面默认 yx-harness:untagged——几乎必错，提前报出来。
if [ -z "${YX_INSTANCE_IMAGE:-}" ]; then
  if [ -f staging-up.last-instance-image ]; then
    YX_INSTANCE_IMAGE="$(cat staging-up.last-instance-image)"
    export YX_INSTANCE_IMAGE
    echo "[staging-up] 实例镜像取上次构建记录：$YX_INSTANCE_IMAGE"
  else
    fail "没有实例镜像记录——先 bash staging-up.sh --build（或导出 YX_INSTANCE_IMAGE）"
  fi
fi

[ -f release-manifest.env ] || fail "release-manifest.env 不存在——先 bash staging-up.sh --build（或在生产 deploy.sh 之后）"

# ── 起栈 ─────────────────────────────────────────────────────────────────
step "起预发栈（compose 项目 $PROJECT）"
compose_isolated up -d litellm-pg spawner-pg redis mock-upstream 2>/dev/null || \
  compose_isolated up -d litellm-pg spawner-pg redis mock-upstream
compose_isolated up -d litellm
echo "  等待 litellm 就绪…"
LITELLM_ADMIN_PORT="$(grep -E '^YX_LITELLM_ADMIN_PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2)"
LITELLM_ADMIN_PORT="${LITELLM_ADMIN_PORT:-19511}"
for i in $(seq 1 90); do
  if curl -fsS -o /dev/null -H "Authorization: Bearer $(grep -E '^LITELLM_MASTER_KEY=' "$ENV_FILE" | tail -1 | cut -d= -f2)" \
      "http://127.0.0.1:${LITELLM_ADMIN_PORT}/health/readiness" 2>/dev/null; then
    echo "  litellm ready"; break
  fi
  [ "$i" = "90" ] && fail "litellm 90 秒未就绪（日志：docker logs ${PROJECT}-litellm-1）"
  sleep 2
done
compose_isolated up -d gateway-front study-backend browser web-proxy photo-deck study-press spawner caddy \
  || fail "compose up 失败"

# ── 数据库迁移（与生产同一步骤）────────────────────────────────────────────
step "Spawner 数据库迁移"
compose_isolated stop -t 10 spawner >/dev/null 2>&1 || true
compose_isolated run --rm --no-deps -T spawner node_modules/.bin/tsx src/migrate-cli.ts || fail "迁移失败"
compose_isolated up -d spawner || fail "spawner 启动失败"

# ── nftables 有意不做 ─────────────────────────────────────────────────────
# bridge yx_tenant 表名全局唯一（模板硬编码），预发应用会覆盖生产的规则。
# 预发跳过；二层隔离用例用 ./staging-smoke.sh --skip-l2（README 有说明）。

step "状态"
docker ps --filter "name=${PROJECT}-" --format "  {{.Names}}\t{{.Status}}"
echo
echo "  预发入口（本机）:  https://app.anxinban.art:19500 （curl -k + --resolve 或 staging-smoke.sh）"
echo "  冒烟:  bash staging-smoke.sh          # 完整链路（含实例创建）"
echo "        bash staging-smoke.sh --quick  # 无实例层快速验证"
echo "  拆栈:  bash staging-down.sh          # 保留数据卷；--full 连卷一起删"
