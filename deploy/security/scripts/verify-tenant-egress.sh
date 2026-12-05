#!/usr/bin/env bash
# TASK-4.2 出站白名单验证：在 tenant 网络里起一个临时容器，逐项探测。
#
#   ./verify-tenant-egress.sh --network tenant-net \
#     --gateway gateway --study study-backend \
#     [--other-instance 172.20.0.7] [--host-ip 10.0.0.15]
#
# 期望：
#   gateway:4000 / study:8896 可连通；公网、云元数据、其他实例均不可连通。
# 只在 Linux 上具有完整意义（nftables 规则无法在 macOS 加载）；macOS 会给出
# 警告但仍执行探测，失败结果如实输出。

set -u

NETWORK="tenant-net"
GATEWAY="gateway"
STUDY="study-backend"
SEARCH=""
BROWSER=""
OTHER=""
HOST_IP=""
IMAGE="${IMAGE:-yx-harness:m1}"
NODE_BIN="${NODE_BIN:-/usr/local/bin/node}"

while [ $# -gt 0 ]; do
  case "$1" in
    --network) NETWORK="$2"; shift 2 ;;
    --gateway) GATEWAY="$2"; shift 2 ;;
    --study)   STUDY="$2";   shift 2 ;;
    --search)  SEARCH="$2";  shift 2 ;;
    --browser) BROWSER="$2"; shift 2 ;;
    --other-instance) OTHER="$2"; shift 2 ;;
    --host-ip) HOST_IP="$2"; shift 2 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

# 宿主机内网 IP：容器不应能访问（tenant-net 是 internal，没有默认路由）。
if [ -z "$HOST_IP" ]; then
  HOST_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
fi

if [ "$(uname -s)" != "Linux" ]; then
  echo "警告：当前不是 Linux，nftables 规则未生效，本脚本的失败项不代表配置错误。" >&2
fi

# 只取容器在目标网络上的 IP（多网卡容器不能取“第一个”地址）。
container_ip() {
  docker inspect \
    -f '{{with index .NetworkSettings.Networks "'"$NETWORK"'"}}{{.IPAddress}}{{end}}' \
    "$1" 2>/dev/null
}

GATEWAY_IP="$(container_ip "$GATEWAY")"
STUDY_IP="$(container_ip "$STUDY")"
SEARCH_IP=""
if [ -n "$SEARCH" ]; then SEARCH_IP="$(container_ip "$SEARCH")"; fi
BROWSER_IP=""
if [ -n "$BROWSER" ]; then BROWSER_IP="$(container_ip "$BROWSER")"; fi
if [ -z "$GATEWAY_IP" ] || [ -z "$STUDY_IP" ]; then
  echo "无法解析 gateway/study 在 $NETWORK 上的 IP。" >&2
  exit 2
fi
if [ -n "$SEARCH" ] && [ -z "$SEARCH_IP" ]; then
  echo "无法解析 search($SEARCH) 在 $NETWORK 上的 IP。" >&2
  exit 2
fi
if [ -n "$BROWSER" ] && [ -z "$BROWSER_IP" ]; then
  echo "无法解析 browser($BROWSER) 在 $NETWORK 上的 IP。" >&2
  exit 2
fi

targets="{\"label\":\"internet\",\"host\":\"1.1.1.1\",\"port\":443,\"expect\":false},"
targets+="{\"label\":\"cloud-metadata\",\"host\":\"169.254.169.254\",\"port\":80,\"expect\":false},"
targets+="{\"label\":\"gateway\",\"host\":\"$GATEWAY_IP\",\"port\":4000,\"expect\":true},"
targets+="{\"label\":\"study\",\"host\":\"$STUDY_IP\",\"port\":8896,\"expect\":true}"
if [ -n "$SEARCH_IP" ]; then
  targets+=",{\"label\":\"web-proxy\",\"host\":\"$SEARCH_IP\",\"port\":8099,\"expect\":true}"
fi
if [ -n "$BROWSER_IP" ]; then
  targets+=",{\"label\":\"browser\",\"host\":\"$BROWSER_IP\",\"port\":8097,\"expect\":true}"
fi
if [ -n "$OTHER" ]; then
  targets+=",{\"label\":\"other-instance\",\"host\":\"$OTHER\",\"port\":3180,\"expect\":false}"
fi
if [ -n "$HOST_IP" ] && [ "$HOST_IP" != "127.0.0.1" ]; then
  targets+=",{\"label\":\"host\",\"host\":\"$HOST_IP\",\"port\":22,\"expect\":false}"
fi

probe='
const net = require("node:net");
const targets = JSON.parse(process.env.YXP_TARGETS);
function attempt(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}
(async () => {
  let failures = 0;
  for (const t of targets) {
    const reached = await attempt(t.host, t.port, 3000);
    const ok = reached === t.expect;
    if (!ok) failures += 1;
    console.log(`${ok ? "PASS" : "FAIL"}  ${t.label} ${t.host}:${t.port} ` +
      `期望${t.expect ? "可连通" : "不可连通"}，实际${reached ? "可连通" : "不可连通"}`);
  }
  process.exit(failures);
})();
'

echo "== 出站白名单验证：network=$NETWORK gateway=$GATEWAY_IP study=$STUDY_IP =="
docker run --rm --network "$NETWORK" --entrypoint "$NODE_BIN" \
  -e "YXP_TARGETS=[$targets]" "$IMAGE" -e "$probe"
status=$?
echo "== 失败项：$status =="
exit "$status"
