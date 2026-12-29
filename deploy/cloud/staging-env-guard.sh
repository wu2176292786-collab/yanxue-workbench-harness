#!/usr/bin/env bash
# 预发环境隔离守卫（PR #33 返修 P1-2；二审 2-1 升级为 env -i 范式）。
# staging-up.sh source 本文件；staging-env-guard-selftest.sh 直接单测它。
#
# 两道防线各自的位置：
#   1. .env.staging 内容面 → staging-env-write.py 分类强制重写（结构强制偏移/
#      密钥独立随机/付费强制 mock/A5 清空/旋钮白名单保留/畸形拒绝）。
#      穷举归类表 101 键（base compose 99 个插值〔含 COMPOSE_PROFILES〕+
#      handbook overlay 独有 2）在该脚本 TABLE 里。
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

# ── release-manifest.staging.env 白名单+值校验（三审/四审 P2-2）──────
# compose 语义后 --env-file 覆盖前文件。四审残留修复两点：
#   1. 预发用独立清单 release-manifest.staging.env，绝不消费生产共享的
#      release-manifest.env——生产 A5 激活态写出的共享清单本身就是合法
#      生产格式（绝对密钥目录），共享消费会把生产 keys 目录挂进预发。
#      独立清单由 staging-up.sh 派生：镜像行继承共享清单（预发验证的就
#      是生产将跑的镜像），keydir 恒为关闭态占位。
#   2. 白名单不只校验键名：YX_A5_KEYDIR_BIND_SOURCE 的值必须逐字符等于
#      ./a5-vkey-placeholder——其他值（绝对路径/别的相对路径）fail-closed。
# compose_isolated 每次调用前 fail-closed 校验。
STAGING_MANIFEST=release-manifest.staging.env

manifest_allowed_keys() {
  printf '%s\n' \
    YX_LITELLM_IMAGE \
    YX_SPAWNER_IMAGE \
    YX_RADAR_IMAGE \
    YX_GATEWAY_FRONT_IMAGE \
    YX_WEB_PROXY_IMAGE \
    YX_BROWSER_IMAGE \
    YX_STUDY_BACKEND_IMAGE \
    YX_STUDY_PRESS_IMAGE \
    YX_PHOTO_DECK_IMAGE \
    YX_DOCKER_PROXY_IMAGE \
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
allowed = set("""YX_LITELLM_IMAGE YX_SPAWNER_IMAGE YX_RADAR_IMAGE YX_GATEWAY_FRONT_IMAGE
YX_WEB_PROXY_IMAGE YX_BROWSER_IMAGE YX_STUDY_BACKEND_IMAGE
YX_STUDY_PRESS_IMAGE YX_PHOTO_DECK_IMAGE YX_DOCKER_PROXY_IMAGE YX_A5_KEYDIR_BIND_SOURCE""".split())
assign = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$")
bad, malformed, keydir_bad = [], [], []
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
    key, val = m.group(1), m.group(2)
    if key not in allowed:
        bad.append(f"{key}(line {lineno})")
        continue
    if key == "YX_A5_KEYDIR_BIND_SOURCE":
        # 值锁死（四审 P2-2 残留）：只允许规范关闭态占位——生产激活态的
        # 绝对路径会把生产 A5 keys 目录只读挂进预发 study-backend（该 bind
        # 在 compose 里无条件存在，不看 A5 开关）。引号形态也拒绝——
        # compose 会解引号，绕过逐字符比对。
        if val != "./a5-vkey-placeholder":
            keydir_bad.append(f"line {lineno} 值 {val[:60]!r}")
out = []
if bad:
    out.append("KEYS:" + ",".join(bad))
if malformed:
    out.append("MALFORMED:" + ",".join(malformed))
if keydir_bad:
    out.append("KEYDIR:" + ";".join(keydir_bad))
print("|".join(out))
PYEOF
)"
  case "$bad" in
    "") return 0 ;;
    UNREADABLE:*)
      echo "[staging-env-guard] FAIL: $manifest 不可读（${bad#UNREADABLE:}）——fail-closed 拒绝 compose 调用" >&2
      return 1 ;;
    *KEYDIR:*)
      echo "[staging-env-guard] FAIL: $manifest 的 YX_A5_KEYDIR_BIND_SOURCE 值不是规范关闭态 ./a5-vkey-placeholder——预发绝不接受生产/绝对密钥目录（生产激活态清单是合法生产格式，但会把生产 A5 keys 挂进预发）。重新派生：bash staging-up.sh --init 或 --build。" >&2
      return 1 ;;
    *)
      echo "[staging-env-guard] FAIL: $manifest 含白名单外键或畸形行（${bad}）——该文件后加载可整体覆盖 .env.staging 的分类强制，只允许 10 个镜像行 + YX_A5_KEYDIR_BIND_SOURCE。重新派生：bash staging-up.sh --init 或 --build。" >&2
      return 1 ;;
  esac
}

# compose_isolated <args...> —— 预发 compose 的唯一调用通道。
# env -i 起干净环境（PATH/HOME 必备），只按白名单回注变量。
# 每次调用前 fail-closed 校验 release-manifest.staging.env 键白名单与
# keydir 值锁（三审/四审 P2-2）。
# STAGING_COMPOSE_EXTRA_ARGS 由调用方设置（验证叠加层 -f 参数，可空）。
compose_isolated() {
  validate_release_manifest "$STAGING_MANIFEST" || return 1
  local -a env_args=("PATH=$PATH")
  [ -n "${HOME:-}" ] && env_args+=("HOME=$HOME")
  local v
  while IFS= read -r v; do
    if [ -n "${!v+x}" ]; then env_args+=("$v=${!v}"); fi
  done < <(compose_whitelist_vars)
  # shellcheck disable=SC2086
  env -i "${env_args[@]}" docker compose -p yx-staging \
    -f docker-compose.yml ${STAGING_COMPOSE_EXTRA_ARGS:-} \
    --env-file .env.staging --env-file "$STAGING_MANIFEST" "$@"
}
