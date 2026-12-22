#!/usr/bin/env bash
# 预发冒烟：smoke.sh 的预发封装——生产同款测试集，经环境变量切到 yx-staging 项目。
#
#   bash staging-smoke.sh            # 完整链路：注册→登录→实例创建→代理→隔离矩阵
#   bash staging-smoke.sh --quick    # 无实例层（栈健康 + 网关链 + 研学后端）
#   bash staging-smoke.sh --skip-l2  # 只跳过依赖 nftables 的实例间二层断言
#
# --skip-l2 的精确语义（二审 P3 更正）：只跳过依赖 nftables 的实例互访
# 断言；bwrap/seccomp 用例与 nftables 无关，任何模式下都照常执行。
# 为什么要跳过 nftables：bridge yx_tenant 表名全局唯一（模板硬编码），
# 预发应用规则会覆盖生产——预发有意不配 nftables，SKIP 输出会如实写明
# 「实例二层互访未隔离」，且该断言必须在生产发布窗口内跑未跳过冒烟验证。
# 默认不加 --skip-l2 时二层用例会如实 FAIL——这是有意设计：误跑生产参数
# 冒烟（能看到二层防线）与误跑预发（二层必然缺席）不能用同一个沉默结果。
#
# 全程 mock 上游零费用——预发的 provider-upstream.env 由 staging-up.sh 写成
# mock 值。网关链默认只做零成本接线验证（key 签发→模型清单→吊销，不发
# 模型请求，与 smoke.sh 的 PR #31 语义一致）；--llm-chain 显式付费探针
# 打到 mock-upstream 容器，不计费。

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
