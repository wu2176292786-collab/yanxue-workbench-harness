#!/usr/bin/env bash
# 预发环境隔离守卫（PR #33 返修 P1-2）。staging-up.sh source 本文件；
# staging-env-guard-selftest.sh 直接单测其中两个函数。
#
# 两个问题各自的防线：
#   1. .env.staging 里的隔离变量被手改/复制生产值 → env_force 每次 up/init
#      强制规范化覆盖（在 staging-up.sh 里，以这里的清单为准）。
#   2. shell 导出的同名变量在 compose 插值中优先于 --env-file → compose_isolated
#      调用前把继承的 YX_* 全部 env -u 屏蔽，只放行白名单旋钮。
#
# 白名单刻意只收「不触碰隔离边界」的构建/平台/时序旋钮；任何新增旋钮进来前
# 必须回答：它能不能把预发指到生产的路径/网络/密钥？能就不是旋钮，必须进
# 强制规范化清单而不是白名单。

# 强制规范化的隔离变量（每次 up/init 一律覆盖为预发偏移值，不保留既有值）。
# 注意 .env.staging 里的密钥（PG 密码/会话签名/master key 等）不在此列：
# 它们不是成本/隔离面（成本面密钥在宿主树 provider-upstream.env，每次 up
# 强制重写为 mock），且强制轮换会让预发会话/虚拟密钥每次 up 全部失效。
staging_isolation_vars() {
  printf '%s\n' \
    YX_NET_PREFIX \
    YX_TENANT_IPBASE \
    YX_CADDY_PORTMAP \
    YX_CADDY_RELAY_PORTMAP \
    YX_LITELLM_ADMIN_PORT \
    YX_INSTANCE_PUBLIC_PORT \
    YX_LITELLM_CONTAINER_NAME \
    YX_HOST_ETC \
    YX_HOST_INSPIRATION \
    YX_HOST_GATEWAY_DIR \
    YX_INSTANCE_OWNER \
    YX_PREWARM_SIZE \
    YX_MAX_INSTANCES \
    YX_RADAR_DAILY_CALL_LIMIT \
    YX_RADAR_DAILY_COIN_LIMIT
}

# compose_isolated <args...> —— 预发 compose 的唯一调用通道。
# 屏蔽继承的 YX_* shell 环境（operator 环境残留、误 export 的生产值都进不来），
# 白名单旋钮原样透传（它们已在调用方环境里 export，env -u 不动它们）。
# STAGING_COMPOSE_EXTRA_ARGS 由调用方设置（验证叠加层 -f 参数，可空）。
compose_isolated() {
  local keep='^(YX_TARGET_PLATFORM|YX_INSTANCE_IMAGE|YX_INSTANCE_START_TIMEOUT_MS|YX_STAGING_COMPOSE_EXTRA|YX_DOCKER_CLI_BINARY|YX_STAGING_HOST_ROOT|YX_TAG|YX_REVISION)$'
  local -a unset_args=()
  local v
  while IFS= read -r v; do
    # shellcheck disable=SC3010
    [[ $v =~ $keep ]] || unset_args+=("-u" "$v")
  done < <(compgen -v YX_)
  # shellcheck disable=SC2086
  env ${unset_args[@]+"${unset_args[@]}"} docker compose -p yx-staging \
    -f docker-compose.yml ${STAGING_COMPOSE_EXTRA_ARGS:-} \
    --env-file .env.staging --env-file release-manifest.env "$@"
}
