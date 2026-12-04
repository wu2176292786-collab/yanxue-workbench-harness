#!/usr/bin/env bash
# 生成邀请码（在云服务器仓库副本里执行）。用法：
#   ./invite.sh --note "张三 研学A机构" --days 7
# 输出只显示一次；逐个私发，不要贴群。
set -euo pipefail
cd "$(dirname "$0")"

PG_PW="$(grep -E '^YX_SPAWNER_PG_' .env | tail -1 | cut -d= -f2)"
docker run --rm --network yx-cloud_spawner-net --env-file .env \
  -e YX_DATABASE_URL="postgres://yx:${PG_PW}@spawner-pg:5432/yx_spawner" \
  yx-spawner:wave2 node_modules/.bin/tsx src/cli/invite.ts "$@"
