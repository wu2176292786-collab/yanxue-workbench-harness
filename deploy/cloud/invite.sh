#!/usr/bin/env bash
# 生成邀请码（在云服务器仓库副本里执行）。用法：
#   ./invite.sh --note "张三 研学A机构" --days 7
# 输出只显示一次；逐个私发，不要贴群。
set -euo pipefail
cd "$(dirname "$0")"

# 在运行中的 spawner 容器内执行（环境完整，避免与 compose 漂移）
# YX_INVITE_SPAWNER_CONTAINER：预发环境冒烟用（staging-smoke.sh 注入 yx-staging-spawner-1），默认生产。
docker exec "${YX_INVITE_SPAWNER_CONTAINER:-yx-cloud-spawner-1}" node_modules/.bin/tsx src/cli/invite.ts "$@"
