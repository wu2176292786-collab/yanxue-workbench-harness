// Run only in a disposable network namespace. No host mounts, Docker socket or published ports.
import { renderPilot } from './render-exp09-egress.mjs'

const hosts = ['target', 'pilot', 'gateway', 'spawner', 'study', 'search', 'browser', 'other']
const bridge = 'br-123456789abc'
const ips = Object.fromEntries(hosts.map((name, i) => [name, '192.0.2.' + (i + 1)]))
const rules = renderPilot({ bridge, ...ips })
const shell = `
set -eu
# Never touch a namespace with an uplink or existing firewall.
test "$$" = 1
test "$(ip -o link show up)" = ""
test "$(nft list tables)" = ""
mount --make-rprivate /
mount -t tmpfs tmpfs /tmp
mount -t tmpfs tmpfs /run
ip link add ${bridge} type bridge
ip link set ${bridge} up
${hosts.map(name => `
ip netns add ${name}
ip link add v-${name} type veth peer name eth0 netns ${name}
ip link set v-${name} master ${bridge} up
ip -n ${name} address add ${ips[name]}/24 dev eth0
ip -n ${name} link set eth0 up
ip netns exec ${name} python3 -c '
import socket, select
listeners = []
for port in (3180, 4000, 8080, 8896):
    s = socket.socket()
    s.bind(("0.0.0.0", port))
    s.listen()
    listeners.append(s)
while True:
    for s in select.select(listeners, [], [])[0]:
        with s.accept()[0] as c: c.sendall(b"ok")
' &
`).join('')}
cat > /tmp/pilot.nft <<'RULES'
${rules}
RULES
nft -c -f /tmp/pilot.nft
probe() {
  echo "$1 -> $2:$3 ($4)"
  ip netns exec "$1" python3 - "$2" "$3" "$4" <<'PY'
import socket, sys
dst, port, expected = sys.argv[1:]
try:
    with socket.create_connection((dst, int(port)), timeout=1) as s:
        assert s.recv(8) == b"ok"
except TimeoutError:
    if expected != "deny": raise
else:
    if expected != "allow": raise SystemExit("unexpected connection")
PY
}
sleep 1
probe target ${ips.study} 8896 allow
probe other ${ips.pilot} 8896 allow
nft -f /tmp/pilot.nft
probe target ${ips.pilot} 8896 allow
probe spawner ${ips.pilot} 8896 allow
probe target ${ips.gateway} 4000 allow
probe target ${ips.spawner} 8080 allow
probe spawner ${ips.target} 3180 allow
probe other ${ips.study} 8896 allow
probe target ${ips.study} 8896 deny
probe study ${ips.target} 3180 deny
probe other ${ips.pilot} 8896 deny
probe pilot ${ips.other} 3180 deny
probe target ${ips.pilot} 8080 deny
probe target ${ips.gateway} 8896 deny
probe pilot ${ips.study} 8896 deny
nft delete table bridge yx_tenant
probe target ${ips.study} 8896 allow
probe other ${ips.pilot} 8896 allow
`
process.stdout.write(shell)
