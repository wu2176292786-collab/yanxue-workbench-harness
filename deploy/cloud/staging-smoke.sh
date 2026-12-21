#!/usr/bin/env bash
# 预发冒烟：smoke.sh 的预发封装——生产同款测试集，经环境变量切到 yx-staging 项目。
#
#   bash staging-smoke.sh            # 完整链路：注册→登录→实例创建→代理→隔离矩阵
#   bash staging-smoke.sh --quick    # 无实例层（栈健康 + 网关链 + 研学后端）
#   bash staging-smoke.sh --skip-l2  # 跳过二层（nftables/bwrap）用例
#
# 为什么要 --skip-l2：bridge yx_tenant nftables 表名全局唯一（模板硬编码），
# 预发应用规则会覆盖生产——预发有意不配 nftables，实例互访/出站的二层用例
# 在预发不适用（internal 网络一层仍在，只是没有 nftables 第二道门）。
# 默认不加 --skip-l2 时二层用例会如实 FAIL——这是有意设计：误跑生产参数
# 冒烟（能看到二层防线）与误跑预发（二层必然缺席）不能用同一个沉默结果。
#
# 全程 mock 上游零费用——预发的 provider-upstream.env 由 staging-up.sh 写成
# mock 值，网关链的 key 签发/文本/生图全部打到 mock-upstream 容器。

set -euo pipefail
cd "$(dirname "$0")"

ARGS=()
SKIP_L2=0
for a in "$@"; do
  if [ "$a" = "--skip-l2" ]; then SKIP_L2=1; else ARGS+=("$a"); fi
done
# --skip-l2 的实现在 smoke.sh 内部（YX_SMOKE_SKIP_L2=1），这里只翻译参数。

export YX_SMOKE_PROJECT=yx-staging
export YX_SMOKE_IPBASE=172.32.41
export YX_SMOKE_NET=yx-staging-tenant-net
export YX_SMOKE_PORT=19500
export YX_SMOKE_ENV_FILE=.env.staging
export YX_SMOKE_SKIP_L2="$SKIP_L2"

# 邀请码生成也要打预发的 spawner（invite.sh 写死 yx-cloud-spawner-1，
# 用 docker exec 的项目名替身包装；不复制 invite.sh 逻辑）。
exec bash ./smoke.sh "${ARGS[@]}"
