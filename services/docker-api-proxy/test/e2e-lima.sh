#!/usr/bin/env bash
# docker-api-proxy 对抗性 E2E —— 宿主机驱动（工作包 2-2）。
#
# 用法：bash services/docker-api-proxy/test/e2e-lima.sh
#
# 三部分：
#   1. 编译代理（VM node 22 不能原生跑 TS），与 e2e-vm.sh / seccomp /
#      从 spawner 字节级提取的 replaceTokenScript 一起打进 tar 推入 Lima VM；
#   2. VM 内双栈（yx-cloud / yx-staging owner）真实 daemon 对抗矩阵（e2e-vm.sh）；
#   3. 宿主机侧 compose 结构静态断言（J1–J12：spawner 无 docker.sock /
#      无 /etc/yx 父挂载 / DOCKER_HOST 指代理 / 代理面最小化）。
#
# 不连生产、不用真实镜像（合成 alpine harness 替身）、不产生任何费用。

set -euo pipefail

VM="${YX_E2E_LIMA_VM:-gvisor-spike}"
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
PKG="$REPO/services/docker-api-proxy"

command -v limactl >/dev/null || { echo "需要 limactl" >&2; exit 2; }
limactl list 2>/dev/null | grep -q "$VM.*Running" || { echo "Lima VM $VM 未运行" >&2; exit 2; }

echo "==[e2e]== 1/3 编译代理并打包推送"

(cd "$PKG" && ./node_modules/.bin/tsc -p tsconfig.json) || { echo "代理编译失败" >&2; exit 1; }
[ -f "$PKG/dist/index.js" ] || { echo "dist/index.js 缺失" >&2; exit 1; }

# 从 shapes.ts 提取 replaceTokenScript 原文（字节级，与代理承认的那份同源）
python3 - "$PKG/src/shapes.ts" <<'PYEOF'
import sys
src = open(sys.argv[1]).read()
marker = "export const REPLACE_TOKEN_SCRIPT = `"
start = src.index(marker) + len(marker)
end = src.index("`;", start)
open("/tmp/yx-e2e-rts.js", "w").write(src[start:end])
PYEOF

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bundle"
cp -R "$PKG/dist" "$WORK/bundle/dist"
cp "$REPO/deploy/security/seccomp-bwrap.json" "$WORK/bundle/seccomp.json"
cp "$HERE/e2e-vm.sh" "$WORK/bundle/e2e-vm.sh"
cp /tmp/yx-e2e-rts.js "$WORK/bundle/rts.js"
tar -C "$WORK" -cf "$WORK/bundle.tar" bundle

limactl shell "$VM" -- bash -c 'rm -rf /tmp/yx-proxy-e2e && mkdir -p /tmp/yx-proxy-e2e'
cat "$WORK/bundle.tar" | limactl shell "$VM" -- bash -c 'tar -C /tmp/yx-proxy-e2e -xf - --strip-components=1 && ls /tmp/yx-proxy-e2e' | grep -q "rts.js" \
  || { echo "bundle 推送失败" >&2; exit 1; }
echo "   bundle 已就位"

echo "==[e2e]== 2/3 VM 双栈对抗矩阵"
VM_RC=0
limactl shell "$VM" -- bash /tmp/yx-proxy-e2e/e2e-vm.sh || VM_RC=$?

echo "==[e2e]== 3/3 compose 结构静态断言（宿主侧）"
J_RC=0
python3 - "$REPO/deploy/cloud/docker-compose.yml" <<'PYEOF' || J_RC=$?
import re, sys

src = open(sys.argv[1]).read()
# 整行注释不参与结构断言（注释里的 docker.sock / YX_INSTANCE_SECCOMP_PROFILE
# 是说明文字不是配置）；行尾注释保留原样，键值行不受影响。
lines = [l for l in src.splitlines() if not l.lstrip().startswith("#")]

def service_block(name):
    """取 services: 下 '  <name>:' 服务块的行区间（两空格缩进键）。"""
    start = None
    for i, line in enumerate(lines):
        if re.match(rf"^  {re.escape(name)}:\s*$", line):
            start = i
            break
    if start is None:
        return []
    end = len(lines)
    for j in range(start + 1, len(lines)):
        if re.match(r"^  [a-zA-Z0-9_-]+:\s*$", lines[j]):
            end = j
            break
    return lines[start:end]

def sub_block(block, key):
    """服务块内 '    <key>:' 子块。"""
    start = None
    for i, line in enumerate(block):
        if re.match(rf"^    {re.escape(key)}:\s*$", line):
            start = i
            break
    if start is None:
        return []
    end = len(block)
    for j in range(start + 1, len(block)):
        if re.match(r"^    [a-zA-Z0-9_-]+:", block[j]):
            end = j
            break
    return block[start:end]

spawner = service_block("spawner")
proxy = service_block("docker-api-proxy")
spawner_vols = "\n".join(sub_block(spawner, "volumes"))
spawner_env = "\n".join(sub_block(spawner, "environment"))
spawner_nets = "\n".join(sub_block(spawner, "networks"))
proxy_vols = "\n".join(sub_block(proxy, "volumes"))
proxy_env = "\n".join(sub_block(proxy, "environment"))
proxy_nets = "\n".join(sub_block(proxy, "networks"))

results = []
def chk(name, cond):
    results.append((name, bool(cond)))

chk("J1 spawner 无 docker.sock 挂载", "docker.sock" not in spawner_vols)
# 父挂载形如 ${YX_HOST_ETC:-/etc/yx}:/etc/yx——agent-config 子挂载是保留项，
# 判父挂载看容器侧路径恰好是 /etc/yx（不是 /etc/yx/agent-config）。
chk("J2 spawner 无 /etc/yx 父挂载", not any(
    re.search(r":/etc/yx\s*(:ro|:rw)?\s*$", line.replace(" ", ""))
    for line in spawner_vols.splitlines()))
chk("J3 spawner 保留 agent-config 挂载", "agent-config:/etc/yx/agent-config" in spawner_vols.replace(" ", ""))
chk("J4 spawner DOCKER_HOST 指代理", "DOCKER_HOST: tcp://docker-api-proxy:2375" in spawner_env)
chk("J5 spawner YX_DOCKER_PROXY_URL 配置", "YX_DOCKER_PROXY_URL: http://docker-api-proxy:2375" in spawner_env)
chk("J6 spawner 无 seccomp profile env", "YX_INSTANCE_SECCOMP_PROFILE" not in spawner_env)
chk("J7 代理持真实 socket", "/var/run/docker.sock:/var/run/docker.sock" in proxy_vols.replace(" ", ""))
chk("J8 代理只读 seccomp 挂载", re.search(r"seccomp-bwrap\.json:.*:ro", proxy_vols.replace(" ", "")) is not None)
net_lines = [l for l in proxy_nets.splitlines() if re.match(r"^\s+-\s", l)]
chk("J9 代理网络只有 docker-net", bool(net_lines) and all("docker-net" in l for l in net_lines) and len(net_lines) == 1)
chk("J10 spawner 在 docker-net", "docker-net" in spawner_nets)
chk("J11 代理 owner 固定配置", "YX_PROXY_OWNER" in proxy_env)
secret_keys = [l for l in proxy_env.splitlines()
               if re.match(r"^\s+[A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD)", l)]
chk("J12 代理无业务密钥 env", not secret_keys)

failed = 0
for name, passed in results:
    print(("PASS" if passed else "FAIL"), name)
    if not passed:
        failed += 1
sys.exit(1 if failed else 0)
PYEOF

echo
if [ "$VM_RC" -eq 0 ] && [ "$J_RC" -eq 0 ]; then
  echo "E2E 全绿（VM 矩阵 + compose 静态断言）"
  exit 0
fi
echo "E2E 有失败：vm_rc=$VM_RC compose_rc=$J_RC" >&2
exit 1
