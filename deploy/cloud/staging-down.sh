#!/usr/bin/env bash
# 预发环境拆栈。
#
#   bash staging-down.sh          # 拆栈，保留全部数据卷（可重新 up 恢复）
#   bash staging-down.sh --full   # 连数据卷 + 预发实例卷 + 宿主配置树一起删
#
# 安全边界：只识别 yx-staging compose 项目的资源——容器/网络按项目名，
# 命名卷按 yx-staging_ 前缀；预发实例容器按「接入 yx-staging-tenant-net」
# 识别（实例命名与生产同型 yx-inst-*，这是跨项目共享命名池的已知妥协，
# 所以绝不能用名字前缀判断归属）。生产资源一律不碰。

set -euo pipefail
cd "$(dirname "$0")"

PROJECT=yx-staging
ENV_FILE=.env.staging
FULL=0
[ "${1:-}" = "--full" ] && FULL=1

fail() { echo "[staging-down] FAIL: $*" >&2; exit 1; }
command -v docker >/dev/null 2>&1 || fail "docker 不可用"

# 宿主配置树根：从 .env.staging 的 YX_HOST_ETC 反推（/etc 尾段去掉），
# 环境变量 YX_STAGING_HOST_ROOT 优先（与 staging-up.sh 一致）。
HOST_ROOT="${YX_STAGING_HOST_ROOT:-}"
if [ -z "$HOST_ROOT" ] && [ -f "$ENV_FILE" ]; then
  host_etc="$(grep -E '^YX_HOST_ETC=' "$ENV_FILE" | tail -1 | cut -d= -f2 || true)"
  [ -n "$host_etc" ] && HOST_ROOT="${host_etc%/etc}"
fi
HOST_ROOT="${HOST_ROOT:-/var/lib/yx-staging}"

echo "==[staging-down]== 预发实例容器（按网络归属 + spawner 管理标签识别）"
# 先记实例卷名再删容器：实例容器在 compose 项目之外，compose down 管不到。
# 必须加 managed 标签过滤：spawner 等基建容器也接入 tenant-net，
# 只按网络选会把基建容器提前 rm -f（compose down 失去对它们的账）。
INSTANCES="$(docker ps -aq --filter "network=${PROJECT}-tenant-net" --filter "label=yx.spawner.managed=true" 2>/dev/null || true)"
INST_VOLUMES=""
if [ -n "$INSTANCES" ]; then
  for c in $INSTANCES; do
    # 只记录 yx-tenant-/yx-prewarm- 前缀的数据卷名（实例数据的唯一形态），
    # bind mount 不属于实例数据，不处理。
    for v in $(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{"\n"}}{{end}}{{end}}' "$c" 2>/dev/null); do
      case "$v" in
        yx-tenant-*-data|yx-prewarm-*-data) INST_VOLUMES="$INST_VOLUMES $v" ;;
      esac
    done
    echo "  停止并删除实例容器 $c"
    docker rm -f "$c" >/dev/null 2>&1 || true
  done
else
  echo "  （无）"
fi

echo "==[staging-down]== compose 栈"
COMPOSE_ENV_ARGS=""
[ -f "$ENV_FILE" ] && COMPOSE_ENV_ARGS="--env-file $ENV_FILE"
MANIFEST_ARGS=""
[ -f release-manifest.env ] && MANIFEST_ARGS="--env-file release-manifest.env"
if [ -n "$COMPOSE_ENV_ARGS" ] && [ -n "$MANIFEST_ARGS" ]; then
  # shellcheck disable=SC2086
  docker compose -p "$PROJECT" -f docker-compose.yml $COMPOSE_ENV_ARGS $MANIFEST_ARGS down --remove-orphans \
    || echo "  compose down 有告警（可能栈本就不在）"
else
  echo "  缺 $ENV_FILE 或 release-manifest.env，跳过 compose down（容器可能已删；卷按前缀清理）"
fi

if [ "$FULL" = "1" ]; then
  echo "==[staging-down]== --full：删除数据卷"
  for v in $INST_VOLUMES; do
    echo "  实例卷 $v"
    docker volume rm "$v" >/dev/null 2>&1 || true
  done
  for v in $(docker volume ls --format '{{.Name}}' | grep "^${PROJECT}_" 2>/dev/null || true); do
    echo "  项目卷 $v"
    docker volume rm "$v" >/dev/null 2>&1 || true
  done
  # 宿主配置树：只删明显属于预发的路径（含 yx-staging 字样），防误伤。
  case "$HOST_ROOT" in
    *yx-staging*)
      if [ -d "$HOST_ROOT" ]; then
        echo "  宿主配置树 $HOST_ROOT"
        rm -rf "$HOST_ROOT" || echo "  ⚠️ 删除失败（权限？），请手工处理"
      fi
      ;;
    *)
      echo "  ⚠️ 宿主配置树路径 $HOST_ROOT 不含 yx-staging 字样，拒绝自动删除——如需清理请手工执行"
      ;;
  esac
  echo "==[staging-down]== 完成（全量）"
else
  echo "==[staging-down]== 完成（数据卷保留；连卷一起删用 --full）"
fi
