#!/usr/bin/env bash
# 预发环境隔离守卫（PR #33 返修 P1-2；二审 2-1 升级为 env -i 范式）。
# staging-up.sh source 本文件；staging-env-guard-selftest.sh 直接单测它。
#
# 两道防线各自的位置：
#   1. .env.staging 内容面 → staging-env-write.py 分类强制重写（结构强制偏移/
#      密钥独立随机/付费强制 mock/A5 清空/旋钮白名单保留/畸形拒绝）。
#      compose 91 个插值变量的穷举归类表在该脚本 TABLE 里。
#   2. shell 环境面 → compose_isolated 用 env -i 构造最小环境：一审的
#      env -u+前缀匹配被非 YX_ 变量击穿（compose 插值里的 LITELLM_MASTER_KEY
#      和激活闸 COMPOSE_PROFILES 都不是 YX_ 前缀）。env -i 范式下不存在
#      「按前缀猜清单」的漏洞——只有显式白名单的键能进入 compose 进程环境。
#
# 白名单刻意只收「不触碰隔离边界」的构建/平台/时序旋钮；任何新增旋钮进来前
# 必须回答：它能不能把预发指到生产的路径/网络/密钥/付费端点？能就不是旋钮。
# compose 插值变量的归类权威在 staging-env-write.py TABLE——旋钮类别的键
# 天然允许经 shell 覆盖（与 .env.staging 里的旋钮语义一致）。

# compose_isolated 环境白名单（键名单独成函数，selftest 直接引用同一来源）：
#   验证旋钮：平台/镜像/超时/叠加层/docker CLI/HOST_ROOT（HOST_ROOT 只影响
#     staging-up 自身路径推导，canonical 校验兜底，不进渲染）
#   构建溯源：YX_TAG/YX_REVISION（build-provenance 注入）
#   docker 客户端自身：DOCKER_HOST/DOCKER_CONTEXT/DOCKER_CONFIG/CERT/TLS
compose_whitelist_vars() {
  printf '%s\n' \
    YX_TARGET_PLATFORM \
    YX_INSTANCE_IMAGE \
    YX_INSTANCE_START_TIMEOUT_MS \
    YX_STAGING_COMPOSE_EXTRA \
    YX_DOCKER_CLI_BINARY \
    YX_STAGING_HOST_ROOT \
    YX_TAG \
    YX_REVISION \
    DOCKER_HOST \
    DOCKER_CONTEXT \
    DOCKER_CONFIG \
    DOCKER_CERT_PATH \
    DOCKER_TLS_VERIFY
}

# ── release-manifest.env 白名单校验（三审 P2-2）──────────────────────
# compose 语义后 --env-file 覆盖前文件：manifest 是生产/预发共享、0644，
# 正常脚本只写镜像行+keydir，但文件损坏/误粘贴/未来脚本多写一行即可
# 让 LITELLM_MASTER_KEY/COMPOSE_PROFILES/owner/付费端点整体覆盖分类强制
# 的结果（评审实测 15 服务+A5 激活）。compose_isolated 每次调用前
# fail-closed 校验：manifest 里出现的键必须在白名单内。
# 白名单 = write-release-manifest.sh / deploy.sh / staging-up.sh --build
# 真实写出的全部键：8 个镜像行 + YX_A5_KEYDIR_BIND_SOURCE。
manifest_allowed_keys() {
  printf '%s\n' \
    YX_LITELLM_IMAGE \
    YX_SPAWNER_IMAGE \
    YX_GATEWAY_FRONT_IMAGE \
    YX_WEB_PROXY_IMAGE \
    YX_BROWSER_IMAGE \
    YX_STUDY_BACKEND_IMAGE \
    YX_STUDY_PRESS_IMAGE \
    YX_PHOTO_DECK_IMAGE \
    YX_A5_KEYDIR_BIND_SOURCE
}

validate_release_manifest() {
  # $1 = manifest 路径。不存在时静默通过（后续 compose 自己会如实报错；
  # staging-up.sh 在 up 前有显式的存在性检查）。
  local manifest="$1"
  [ -f "$manifest" ] || return 0
  local bad
  bad="$(python3 - "$manifest" <<'PYEOF'
import re, sys
path = sys.argv[1]
allowed = set("""YX_LITELLM_IMAGE YX_SPAWNER_IMAGE YX_GATEWAY_FRONT_IMAGE
YX_WEB_PROXY_IMAGE YX_BROWSER_IMAGE YX_STUDY_BACKEND_IMAGE
YX_STUDY_PRESS_IMAGE YX_PHOTO_DECK_IMAGE YX_A5_KEYDIR_BIND_SOURCE""".split())
assign = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=")
bad, malformed = [], []
try:
    text = open(path, encoding="utf-8").read()
except OSError as e:
    print(f"UNREADABLE:{e}")
    sys.exit(0)
for lineno, line in enumerate(text.splitlines(), 1):
    s = line.strip()
    if not s or s.startswith("#"):
        continue
    m = assign.match(line)
    if not m:
        malformed.append(f"{lineno}")
        continue
    if m.group(1) not in allowed:
        bad.append(f"{m.group(1)}(line {lineno})")
out = []
if bad:
    out.append("KEYS:" + ",".join(bad))
if malformed:
    out.append("MALFORMED:" + ",".join(malformed))
print(";".join(out))
PYEOF
)"
  case "$bad" in
    "") return 0 ;;
    UNREADABLE:*)
      echo "[staging-env-guard] FAIL: release-manifest.env 不可读（${bad#UNREADABLE:}）——fail-closed 拒绝 compose 调用" >&2
      return 1 ;;
    *)
      echo "[staging-env-guard] FAIL: release-manifest.env 含白名单外键或畸形行（${bad}）——该文件后加载可整体覆盖 .env.staging 的分类强制，只允许 8 个镜像行 + YX_A5_KEYDIR_BIND_SOURCE。检查文件损坏/误粘贴后重跑 deploy.sh 或 staging-up.sh --build 重新生成。" >&2
      return 1 ;;
  esac
}

# compose_isolated <args...> —— 预发 compose 的唯一调用通道。
# env -i 起干净环境（PATH/HOME 必备），只按白名单回注变量。
# 每次调用前 fail-closed 校验 release-manifest.env 键白名单（三审 P2-2）。
# STAGING_COMPOSE_EXTRA_ARGS 由调用方设置（验证叠加层 -f 参数，可空）。
compose_isolated() {
  validate_release_manifest release-manifest.env || return 1
  local -a env_args=("PATH=$PATH")
  [ -n "${HOME:-}" ] && env_args+=("HOME=$HOME")
  local v
  while IFS= read -r v; do
    if [ -n "${!v+x}" ]; then env_args+=("$v=${!v}"); fi
  done < <(compose_whitelist_vars)
  # shellcheck disable=SC2086
  env -i "${env_args[@]}" docker compose -p yx-staging \
    -f docker-compose.yml ${STAGING_COMPOSE_EXTRA_ARGS:-} \
    --env-file .env.staging --env-file release-manifest.env "$@"
}
