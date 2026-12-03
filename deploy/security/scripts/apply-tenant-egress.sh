#!/usr/bin/env bash
# TASK-4.2 在 Linux 宿主机上应用 tenant-net 出站白名单。
#
#   sudo ./apply-tenant-egress.sh \
#     --network tenant-net \
#     --spawner spawner \
#     --gateway gateway \
#     --study study-backend
#
# 需要：Linux、root、nft、docker。每次实例启停/扩容后重跑（容器 IP 可能变化）。
# macOS 会在参数检查后立即退出——nftables 无法在 macOS 验证。

set -euo pipefail

NETWORK="tenant-net"
SPAWNER="spawner"
GATEWAY="gateway"
STUDY="study-backend"
TEMPLATE="$(cd "$(dirname "$0")/.." && pwd)/nftables/tenant-egress.nft.template"

while [ $# -gt 0 ]; do
  case "$1" in
    --network) NETWORK="$2"; shift 2 ;;
    --spawner) SPAWNER="$2"; shift 2 ;;
    --gateway) GATEWAY="$2"; shift 2 ;;
    --study)   STUDY="$2";   shift 2 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

if [ "$(uname -s)" != "Linux" ]; then
  echo "此脚本只能在 Linux 上应用 nftables（当前：$(uname -s)）。" >&2
  echo "macOS 的对应验证请使用 verify-tenant-egress.sh 并在云上执行。" >&2
  exit 3
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "需要 root（sudo）来加载 nftables 规则。" >&2
  exit 3
fi
if ! command -v nft >/dev/null 2>&1; then
  echo "未安装 nftables（apt-get install nftables）。" >&2
  exit 3
fi

container_ip() {
  local name="$1"
  docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$name" 2>/dev/null \
    | tr ' ' '\n' | grep -E '^[0-9]+\.' | head -n1
}

BRIDGE_ID="$(docker network inspect "$NETWORK" -f '{{.Id}}')"
TENANT_BRIDGE="br-${BRIDGE_ID:0:12}"
SPAWNER_IP="$(container_ip "$SPAWNER")"
GATEWAY_IP="$(container_ip "$GATEWAY")"
STUDY_IP="$(container_ip "$STUDY")"

for pair in "spawner:$SPAWNER_IP" "gateway:$GATEWAY_IP" "study:$STUDY_IP"; do
  name="${pair%%:*}"; ip="${pair#*:}"
  if [ -z "$ip" ]; then
    echo "无法解析 $name 在 $NETWORK 上的 IP；确认容器已启动且接入该网络。" >&2
    exit 4
  fi
done

rendered="$(mktemp)"
trap 'rm -f "$rendered"' EXIT
sed \
  -e "s/__TENANT_BRIDGE__/${TENANT_BRIDGE}/g" \
  -e "s/__SPAWNER_IP__/${SPAWNER_IP}/g" \
  -e "s/__GATEWAY_IP__/${GATEWAY_IP}/g" \
  -e "s/__STUDY_IP__/${STUDY_IP}/g" \
  "$TEMPLATE" > "$rendered"

echo "应用规则：bridge=$TENANT_BRIDGE spawner=$SPAWNER_IP gateway=$GATEWAY_IP study=$STUDY_IP"
nft -f "$rendered"
nft list table inet yx_tenant

echo "完成。验证：sudo ./verify-tenant-egress.sh --network $NETWORK"
