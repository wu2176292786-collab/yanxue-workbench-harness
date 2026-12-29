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
#   镜像来源：release-manifest.staging.env（预发独立清单）——镜像行继承自生产
#   共享清单（预发验证的就是生产将跑的镜像），keydir 恒为关闭态占位；
#   绝不直接消费生产共享清单（A5 激活态的生产清单会把密钥目录挂进预发，四审 P2-2）。
#
# 零费用保证（三审范式）：三道防线。① .env.staging 是 staging-env-write.py
# 的全量生成物——密钥独立随机（.env.staging.secrets 固定）、付费端点强制
# mock、A5 强制清空、复制生产 .env/手改/dotenv 异形全部纠正（穷举归类表
# 101 键 = base compose 99 个插值〔含 COMPOSE_PROFILES〕+ handbook 独有 2，
# 见该脚本 TABLE）。② release-manifest.staging.env 后加载但键白名单+keydir 值锁强制校验
# （compose_isolated 每次调用前 fail-closed）。③ 宿主配置树的
# provider-upstream.env 每次 up 强制重写为 mock 值。shell 环境面由
# compose_isolated 的 env -i 白名单最小环境把守（非 YX_ 的
# LITELLM_MASTER_KEY/COMPOSE_PROFILES 导出也进不来）。
#
# ⚠️ 安全边界实话：工作包 2-2 后预发与生产 spawner 都不再挂 docker.sock，
# Docker 操作各自走本栈 docker-api-proxy（owner 固定、跨 owner 拒绝）。
# 残余风险：预发代理与生产代理共用同一 daemon——预发代理代码自身的漏洞
# 仍是宿主级通道；预发机器的信任等级 = 生产机器，不要用预发验证不可信代码。
# 详见 README「预发环境」节首。
#
# 有意不做（README「预发环境」一节有完整清单）：
#   - nftables 二层白名单：表名 bridge yx_tenant 全局唯一，预发应用会覆盖生产
#     的规则（deploy/security 目录，不在本工作包范围，记为范围外问题）。
#     预发的实例互访隔离只有 internal 网络一层；smoke 的二层用例用 --skip-l2。
#   - DNS/证书：复用生产同域名的自签证书（只读共享），curl -k + --resolve 访问。
#     证书缺失时本脚本每次运行都按 deploy.sh 同一配方（lib-certs.sh）自签补齐
#     （2026-12-22 排练发现 #1：全新机器先预发曾因此 caddy 永远 Restarting）；
#     已存在不覆盖。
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
#   - compose_isolated 用 env -i 构造最小白名单环境——operator 环境残留/
#     误 export 的生产值（含非 YX_ 前缀的 LITELLM_MASTER_KEY/COMPOSE_PROFILES）
#     无法击穿 --env-file（PR #33 返修 P1-2、二审 2-1 env -i 范式）；
#   - 每次调用前校验 release-manifest.staging.env 键白名单+keydir 值锁（四审 P2-2——后加载的
#     env-file 可整体覆盖分类强制，只允许 10 镜像行 + YX_A5_KEYDIR_BIND_SOURCE）；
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

# ── .env.staging 与宿主配置树初始化 ─────────────────────────────────────
# .env.staging 是全量生成物（staging-env-write.py 分类强制重写，见 init_env）。
# 宿主配置树根目录可用环境变量覆盖（本机验证用）：YX_STAGING_HOST_ROOT。
# 该覆盖值 canonical 校验后写进 .env.staging 的 YX_HOST_ETC 等变量，保持一处来源。
HOST_ROOT_RAW="${YX_STAGING_HOST_ROOT:-$HOST_ROOT_DEFAULT}"
# fail-closed（PR #33 二审返修 2-3）：canonical 路径校验——一审的子串匹配
# 被 yx-staging/../prod-sentinel 击穿（含 yx-staging 子串但解析到根外）。
# 规则：python os.path.realpath 消解 .. 与符号链接后，末段必须含 yx-staging
# 字样——验证目录命名惯例（yx-staging-host 等）与默认 /var/lib/yx-staging
# 同时满足；/etc、/ 或生产树形状、含 .. 逃逸段的输入在此被拒。宁可不起栈
# 也不能把 mock 密钥写进生产目录或把预发挂上生产配置。
HOST_ROOT="$(python3 -c "import os,sys;print(os.path.realpath(sys.argv[1]))" "$HOST_ROOT_RAW")"
case "$(basename "$HOST_ROOT")" in
  *yx-staging*) ;;
  *) fail "宿主配置树根 canonical 路径 $HOST_ROOT（输入 $HOST_ROOT_RAW）的末段不含 yx-staging 字样——拒绝继续（用默认 /var/lib/yx-staging 或含 yx-staging 的验证目录；含 .. 逃逸段的输入在此被拒）" ;;
esac

init_env() {
  step ".env.staging 分类强制生成（staging-env-write.py）"
  # PR #33 二审阻断项 1 范式改写：从「缺失才写」到「分类强制」。
  # 结构强制偏移 / 密钥独立随机固定（.env.staging.secrets）/ 付费强制 mock /
  # A5 强制清空 / 旋钮白名单保留 / 未知键丢弃警告 / 重复键与语法畸形拒绝。
  # 穷举归类表（101 键 = base compose 99 个插值〔含 COMPOSE_PROFILES〕+ handbook 独有 2）在脚本 TABLE 里，
  # python3 staging-env-write.py --print-table 打印评审核对清单。
  # 三审 P3-2：覆盖率检查从 CI 门扩展为运行时 fail-closed——compose 新增
  # 插值变量未归类时，writer 只丢弃+警告 rc0，变量静默回退 compose 默认值
  #（若新变量是带真实默认值的付费端点即漏费）。直接跑 staging-up 也拦。
  python3 -I -B "$CLOUD_DIR/staging-env-write.py" --check-coverage \
    "$CLOUD_DIR/docker-compose.yml" "$CLOUD_DIR/docker-compose.handbook.yml" \
    || fail "compose 插值变量归类覆盖不完整（新增变量必须先在 staging-env-write.py TABLE 归类）"
  python3 -I -B "$CLOUD_DIR/staging-env-write.py" \
    --env-file "$ENV_FILE" --secrets-file .env.staging.secrets --host-root "$HOST_ROOT" \
    || fail ".env.staging 生成失败（解析拒绝或写盘失败，详见上方输出）"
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
  # seccomp profile：由 docker-api-proxy 代持并在 /containers/create 强制注入
  #（工作包 2-2；spawner/实例创建路径不再读这个文件）。预发宿主树同样需要一份——
  # 代理容器按 ${YX_HOST_ETC}/seccomp-bwrap.json 只读挂载。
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
# 自签证书补齐（2026-12-22 staging 排练发现 #1）：预发与生产共享本目录的
# caddy/certs/wildcard.{crt,key}（只读挂载，compose 无条件引用）。全新机器
# 「先预发后生产」时证书尚不存在，caddy 会永远 Restarting、smoke 注册全 FAIL
#（排练实证，当时靠手工 openssl 绕过）。缺失时按与 deploy.sh 相同的配方
#（lib-certs.sh 唯一事实源）自签生成；已存在不覆盖、不触碰生产激活证书。
# shellcheck source=deploy/cloud/lib-certs.sh
. "$CLOUD_DIR/lib-certs.sh"
case "$(yx_selfsign_wildcard_cert "$CLOUD_DIR/caddy/certs")" in
  created) echo "[staging-up] 自签通配证书已生成（caddy/certs/；与 deploy.sh 同一配方，两份均缺失才生成）" ;;
  present) : ;;
  incomplete) fail "证书半残留（caddy/certs 只有一份有效，详见上方 lib-certs 输出）——预发与生产共享证书目录，已拒绝覆盖；人工核实缺失原因后恢复，或确认两份都可以重签再 rm 掉现存那份重跑" ;;
  *)       fail "自签证书生成失败（openssl 不可用或 caddy/certs 不可写）" ;;
esac
# 浏览器证明密钥校验与补齐（与生产同一道门；只补缺失项）
python3 -I -B "$CLOUD_DIR/prepare-proof-env.py" "$ENV_FILE" \
  || fail "浏览器证明配置未通过（详见上方输出）"
echo "[staging-up] .env.staging 与宿主配置树就绪"

# ── 预发独立清单派生（四审 P2-2）────────────────────────────────────
# 规则：生产共享 release-manifest.env 存在时每次 up 重新派生（镜像行继承——
# 预发验证的就是生产将跑的镜像；keydir 不继承，恒为关闭态占位）。共享清单
# 不存在时沿用已有的预发清单（--build 产物）并如实提示；两者都没有才失败。
# --build 模式跳过派生：构建段刚写出的就是本批新标签清单，派生会用生产
# 旧标签把它覆盖掉，白构建。
if [ "$MODE" != "build" ]; then
if [ -f release-manifest.env ]; then
  {
    grep -E '^YX_(LITELLM|SPAWNER|RADAR|GATEWAY_FRONT|WEB_PROXY|BROWSER|STUDY_BACKEND|STUDY_PRESS|PHOTO_DECK|DOCKER_PROXY)_IMAGE=' release-manifest.env || true
    printf 'YX_A5_KEYDIR_BIND_SOURCE=./a5-vkey-placeholder\n'
  } > release-manifest.staging.env.tmp
  if ! grep -q '^YX_SPAWNER_IMAGE=' release-manifest.staging.env.tmp; then
    rm -f release-manifest.staging.env.tmp
    fail "生产共享 release-manifest.env 缺少镜像行——文件损坏，先跑 deploy.sh 或 staging-up.sh --build"
  fi
  mv release-manifest.staging.env.tmp release-manifest.staging.env
  chmod 0644 release-manifest.staging.env
elif [ -f release-manifest.staging.env ]; then
  echo "[staging-up] 提示：无生产共享清单，沿用预发独立清单（--build 产物或上次派生）"
else
  fail "release-manifest.env 与 release-manifest.staging.env 都不存在——全新机器首次走预发时这是预期状态，不是损坏：先 bash staging-up.sh --build 构建预发清单（或在生产 deploy.sh 之后再起预发）"
fi
fi
[ -d a5-vkey-placeholder ] || mkdir -p a5-vkey-placeholder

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
  # 预发独立清单（四审 P2-2）：绝不写生产共享的 release-manifest.env——
  # 在 A5 激活的生产宿主上覆盖共享文件会让生产 bind 源在下次 deploy.sh
  # 重新派生前变成 placeholder（裸 compose up 重建 backend 挂空目录，A5 失联）。
  cat > release-manifest.staging.env <<EOF_MANIFEST
# 发布清单：staging-up.sh --build 生成（与 deploy.sh 同一格式），勿手改；不进 git。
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
  chmod 0644 release-manifest.staging.env
  # A5 keydir 派生（三审 P2-2 返修）：预发不承载 A5 试点，派生值恒为关闭态
  # ./a5-vkey-placeholder（compose 无条件 :? 必填，关闭态 bind 源是仓库内空目录）。
  # 不调 write-release-manifest.sh——它按「shell 环境优先、其次生产 .env」读取
  # YX_A5_PILOT_ON 派生：操作员 shell 里的 A5 残留或生产 .env 的激活态会被
  # 带进预发清单。预发的 A5 语义没有输入路径，直接写死关闭态是唯一正确值。
  printf 'YX_A5_KEYDIR_BIND_SOURCE=./a5-vkey-placeholder\n' >> release-manifest.staging.env
  [ -d "$CLOUD_DIR/a5-vkey-placeholder" ] || mkdir -p "$CLOUD_DIR/a5-vkey-placeholder"
  # spawner 镜像需要 docker CLI 二进制（services/spawner/Dockerfile COPY 进镜像，
  # 实例创建是 docker CLI 驱动）。默认用宿主机的 CLI——要求宿主与目标镜像同架构
  #（生产 amd64 服务器天然满足）。跨架构验证场景（如 arm64 宿主机构建 amd64
  # 镜像）用 YX_DOCKER_CLI_BINARY 显式指定一个目标架构的静态 docker CLI。
  if [ -n "${YX_DOCKER_CLI_BINARY:-}" ]; then
    [ -f "${YX_DOCKER_CLI_BINARY}" ] || fail "YX_DOCKER_CLI_BINARY 指向的文件不存在：${YX_DOCKER_CLI_BINARY}（跨架构验证场景需要一个目标架构的静态 docker CLI；不设则用宿主机 CLI）"
    cp "${YX_DOCKER_CLI_BINARY}" "$REPO_ROOT/services/spawner/docker-cli-binary"
  else
    cp "$(command -v docker)" "$REPO_ROOT/services/spawner/docker-cli-binary"
  fi
  trap 'rm -f "$REPO_ROOT/services/spawner/docker-cli-binary"' EXIT
  # 预发不承载 A5 试点：构建清单固定为无钉全集（试点钉只可能出现于生产 .env，
  # 而预发验证的是默认链；带钉服务在生产由 deploy.sh 处理）。
  BUILD_LIST="web-proxy browser photo-deck study-press docker-api-proxy radar spawner gateway-front study-backend"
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
compose_isolated up -d gateway-front study-backend browser web-proxy photo-deck study-press docker-api-proxy radar spawner caddy \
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
