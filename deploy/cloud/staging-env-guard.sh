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

# compose_isolated <args...> —— 预发 compose 的唯一调用通道。
# env -i 起干净环境（PATH/HOME 必备），只按白名单回注变量。
# STAGING_COMPOSE_EXTRA_ARGS 由调用方设置（验证叠加层 -f 参数，可空）。
compose_isolated() {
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
