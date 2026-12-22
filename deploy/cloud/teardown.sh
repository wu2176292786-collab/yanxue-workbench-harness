#!/usr/bin/env bash
# Wave2 清理（在云服务器仓库副本里执行）。
#
#   ./teardown.sh            停止并删除 compose 栈 + 全部实例容器/卷（保留数据库卷）
#   ./teardown.sh --full     额外删除所有数据卷（spawner 库/litellm 库/redis/研学数据）和镜像
#
# 幂等；只动 yx- 前缀资源；不碰宿主机其他任何东西；不卸载 runsc。

set -uo pipefail
cd "$(dirname "$0")"

FULL=0
[ "${1:-}" = "--full" ] && FULL=1

echo "==[teardown]== 1/5 销毁全部 Spawner 实例容器"
for cid in $(docker ps -aq --filter "label=yx.spawner.managed=true"); do
  docker rm -f "$cid" >/dev/null 2>&1 && echo "  removed container ${cid:0:12}"
done
for vol in $(docker volume ls -q --filter "label=yx.spawner.managed=true"); do
  docker volume rm -f "$vol" >/dev/null 2>&1 && echo "  removed volume $vol"
done

echo "==[teardown]== 2/5 停止 compose 栈"
if [ -f .env ]; then
  docker compose -f docker-compose.yml --env-file .env down --remove-orphans 2>&1 | tail -2
else
  echo "  .env 缺失，用默认项目名 down"
  docker compose -p yx-cloud -f docker-compose.yml down --remove-orphans 2>&1 | tail -2
fi

echo "==[teardown]== 3/5 清除 nftables 规则"
nft delete table bridge yx_tenant 2>/dev/null && echo "  bridge yx_tenant deleted" || echo "  bridge yx_tenant 不存在（跳过）"
nft delete table inet yx_tenant 2>/dev/null || true   # 初版备稿遗留（如有）

echo "==[teardown]== 4/5 网络残留检查"
for net in yx-tenant-net yx-egress-net yx-spawner-net; do
  docker network inspect "$net" >/dev/null 2>&1 && echo "  WARN: 网络 $net 仍存在（可能有非 compose 容器连着）"
done
echo "  done"

echo "==[teardown]== 5/5 数据与镜像"
if [ "$FULL" = "1" ]; then
  for vol in yx-cloud_spawner-pgdata yx-cloud_litellm-pgdata yx-cloud_image-quota-redis yx-cloud_study-data; do
    docker volume rm -f "$vol" >/dev/null 2>&1 && echo "  removed volume $vol"
  done
  # 一方镜像统一打 org.opencontainers.image.revision label。删除范围限定
  # reference=yx-*（本项目前缀）——按裸 label 全 daemon 过滤会误伤同机其他
  # 项目带标准 OCI label 的镜像（PR #30 评审 P2）。
  # 不加 -f：被运行中/已停止容器引用的镜像由 Docker 保护，失败如实报告。
  removed=0; kept=0
  for img in $(docker image ls -q --filter "reference=yx-*" --filter "label=org.opencontainers.image.revision" | sort -u); do
    if out="$(docker image rm "$img" 2>&1)"; then
      removed=$((removed + 1)) && echo "  removed image ${img:0:19}"
    else
      kept=$((kept + 1)) && echo "  保留镜像 ${img:0:19}（$(echo "$out" | head -1 | cut -c1-100)）"
    fi
  done
  echo "  镜像清理：删除 $removed 个，保留 $kept 个（原因见上行原话——多为被容器引用，也可能是多 tag 共享同一镜像 ID）"
  echo "  注意：无 revision label 的历史镜像（wave2 / sec-2026* / 旧 yx-litellm:cloud 缓存）不在此范围，需手动 docker image ls 'yx-*' 核对清理"
else
  echo "  保留数据卷（spawner-pgdata/litellm-pgdata/redis/study-data）与镜像；--full 可全部删除"
fi

echo
echo "==[teardown]== 完成。复核："
# capture-first（2026-12-22 SIGPIPE 面统一收口，见 lib-runsc.sh 头注）：容器多
# 时 head 读尽即退，管道上游可能吃 SIGPIPE——复核输出只是给人看的，但 errexit
# 面不该依赖竞态。
teardown_leftovers="$(docker ps -a --format '{{.Names}}' 2>/dev/null | grep -i '^yx-' || true)"
if [ -n "$teardown_leftovers" ]; then
  printf '%s\n' "$teardown_leftovers" | head -20
else
  echo "  无 yx- 容器残留"
fi
echo "  （runsc 安装保留——见 docs/deploy/spike-03-report.md；卸载步骤在 deploy/cloud/README.md）"
