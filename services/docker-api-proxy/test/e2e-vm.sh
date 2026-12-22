#!/usr/bin/env bash
# docker-api-proxy 对抗性 E2E —— VM 内执行部分（工作包 2-2）。
# 由宿主机 e2e-lima.sh 打包推入 Lima VM 后执行；不要直接在宿主机跑。
#
# 矩阵（与任务卡逐条对应）：
#   A  合法全链路：volume create → create → start → cat launch-token →
#      token 注入（hijack stdin）→ 重启读出 → stats/list/inspect → stop/rm/卷删
#   B  跨 owner：预发代理对生产对象 inspect/stop/rm/exec/卷 全拒，list 互不可见
#   C  create 矩阵：host bind / sock bind / privileged / capadd / 端口发布 /
#      host pid·net / runtime 偏离 / 超资源 / 危险镜像 / 假 owner / compose 标签伪造
#   D  exec 矩阵：任意命令 / 其他路径 / 带用户 cat / root token / 篡改脚本 / 未登记 execId
#   E  LiteLLM 重启：本栈目标放行；非 litellm / 跨栈 / CLI restart 实例 全拒
#   F  路径与端点绕过：.. / 编码 / 重复斜杠 / 未知端点
#   G  fail-closed：代理死后 CLI 全失败（无直连回落）
#   H  legacy 无标签：生产代理兼容、预发代理全拒（容器 + 卷双向实证）
#   J13 sentinel：spawner 卷集下 /etc/yx 静态密钥不可达

set -uo pipefail

cd /tmp/yx-proxy-e2e
PASS=0
FAIL=0
FAILED_CASES=()

ok()  { PASS=$((PASS + 1)); echo "PASS  $1"; }
bad() { FAIL=$((FAIL + 1)); FAILED_CASES+=("$1"); echo "FAIL  $1 —— $2" >&2; }
check() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name" "命令失败：$*"; fi; }
check_fail() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then bad "$name" "应被拒绝但成功了：$*"; else ok "$name"; fi; }

# 端口避开 12375/12376（抓包录制器历史占用过）。
PROD="tcp://127.0.0.1:12385"
STG="tcp://127.0.0.1:12386"
dcp() { DOCKER_HOST=$PROD docker "$@"; }
dcs() { DOCKER_HOST=$STG docker "$@"; }

PFX="e2e$((RANDOM % 900 + 100))"
NET="$PFX-tenant"
IID="$(head -c8 /dev/urandom | od -An -tx1 | tr -d ' \n' | sed 's/^/inst_/')"
IID2="$(head -c8 /dev/urandom | od -An -tx1 | tr -d ' \n' | sed 's/^/inst_/')"
CNAME="yx-inst-$IID"
CNAME2="yx-inst-$IID2"
T1="t$((RANDOM % 900 + 100))"
T2="t$((RANDOM % 900 + 100))"
VOL="yx-tenant-${T1}-data"
VOL2="yx-tenant-${T2}-data"
JWT="eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJlMmUifQ.e2esig"
LEN=$(printf '%s' "$JWT" | wc -c | tr -d ' ')

fail_setup() { echo "SETUP-FAIL  $1" >&2; exit 2; }

echo "==[e2e]== 准备：合成 harness 镜像 / 网络 / 双栈代理"

# ── 合成 harness 替身镜像（node 用户 + /data 布局；runsc 下跑）──
mkdir -p img
cat > img/Dockerfile <<'EOF'
FROM node:24-alpine
RUN mkdir -p /data/tenant /data/dsh-home/run && chown -R node:node /data && chmod 700 /data/tenant
USER node
CMD ["sleep", "infinity"]
EOF
docker build -q -t yx-harness:e2e img >/dev/null 2>&1 || docker build -t yx-harness:e2e img >/dev/null || fail_setup "镜像构建"
docker network create "$NET" >/dev/null 2>&1 || true

# runsc 冒烟：合成镜像必须能在 runsc 下启动（否则整链没有意义）
SMOKE=$(docker run -d --rm --runtime runsc yx-harness:e2e 2>/dev/null || echo FAIL)
if [ "$SMOKE" = "FAIL" ]; then fail_setup "runsc 下合成镜像无法启动"; fi
docker kill "$SMOKE" >/dev/null 2>&1 || true

# ── 双栈代理 ──
pkill -f "dist/index.js" 2>/dev/null; sleep 0.3
env YX_PROXY_OWNER=yx-cloud YX_PROXY_PORT=12385 YX_PROXY_HOST=127.0.0.1 \
  YX_PROXY_TENANT_NETWORK="$NET" YX_PROXY_RUNTIME=runsc \
  YX_PROXY_SECCOMP_FILE=/tmp/yx-proxy-e2e/seccomp.json \
  YX_PROXY_ALLOWED_IMAGES=yx-harness:e2e \
  YX_PROXY_LITELLM_CONTAINER="$PFX-litellm" YX_PROXY_LITELLM_PROJECT=yx-cloud \
  nohup node dist/index.js > prod.log 2>&1 &
env YX_PROXY_OWNER=yx-staging YX_PROXY_PORT=12386 YX_PROXY_HOST=127.0.0.1 \
  YX_PROXY_TENANT_NETWORK="$NET" YX_PROXY_RUNTIME=runsc \
  YX_PROXY_SECCOMP_FILE=/tmp/yx-proxy-e2e/seccomp.json \
  YX_PROXY_ALLOWED_IMAGES=yx-harness:e2e \
  YX_PROXY_LITELLM_CONTAINER="$PFX-litellm-staging" YX_PROXY_LITELLM_PROJECT=yx-staging \
  nohup node dist/index.js > staging.log 2>&1 &
sleep 1.2
grep -q "listening" prod.log || fail_setup "生产代理未起来：$(cat prod.log)"
grep -q "listening" staging.log || fail_setup "预发代理未起来：$(cat staging.log)"

# meta 端点：owner 披露（spawner 启动期比对）
META=$(curl -s http://127.0.0.1:12385/yx-proxy-meta)
if echo "$META" | grep -q '"owner":"yx-cloud"'; then ok "A0 meta 端点 owner 披露正确"; else bad "A0 meta 端点" "返回：$META"; fi

# env-file（与 spawner 真实 create 同形状）
printf 'YX_TEST_ENV=1\nYX_SESSION=synthetic\n' > envfile

echo; echo "==[e2e]== A. 合法全链路（生产 owner，pinned CLI 真实形状）"

if dcp volume create --label yx.spawner.managed=true --label yx.spawner.owner=yx-cloud "$VOL" >/dev/null 2>&1; then
  ok "A1 volume create 放行"
  VOWNER=$(docker volume inspect --format '{{index .Labels "yx.spawner.owner"}}' "$VOL" 2>/dev/null)
  if [ "$VOWNER" = "yx-cloud" ]; then ok "A1b 卷 owner 标签注入正确"; else bad "A1b 卷 owner 注入" "实际 [$VOWNER]"; fi
else
  bad "A1 volume create 放行" "合法卷创建被拒"
fi

# 播种 launch-token + /data 属主布局（直接 daemon——模拟实例镜像运行时产物）
docker run --rm -v "$VOL:/data" alpine sh -c \
  'mkdir -p /data/dsh-home/run /data/tenant && echo seedtoken-123 > /data/dsh-home/run/launch-token && chown -R 1000:1000 /data && chmod 700 /data/tenant' >/dev/null 2>&1 \
  || fail_setup "卷播种"

CREATE_OUT=$(dcp create --pull=never --name "$CNAME" \
  --label yx.spawner.managed=true --label yx.spawner.owner=yx-cloud \
  --label "yx.instance-id=$IID" --label yx.tenant-id=$T1 \
  --runtime runsc --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 512m --cpus 1.0 --pids-limit 256 --restart no \
  -v "$VOL:/data" --network "$NET" --env-file envfile \
  yx-harness:e2e 2>&1)
if [ $? -eq 0 ]; then ok "A2 create（合法形状）放行"; else bad "A2 create（合法形状）放行" "$CREATE_OUT"; fi
CID=$(echo "$CREATE_OUT" | tail -1 | tr -d '[:space:]')

# 地面真值（直连 daemon 核验代理重写结果）
if [ -n "$CID" ]; then
  SECCOMP_INJECTED=$(docker inspect --format '{{json .HostConfig.SecurityOpt}}' "$CID" 2>/dev/null)
  case "$SECCOMP_INJECTED" in
    *seccomp=*) ok "A2b seccomp 由代理注入容器" ;;
    *) bad "A2b seccomp 注入" "SecurityOpt=$SECCOMP_INJECTED" ;;
  esac
  RT=$(docker inspect --format '{{.HostConfig.Runtime}}' "$CID" 2>/dev/null)
  if [ "$RT" = "runsc" ]; then ok "A2c runtime 强制 runsc"; else bad "A2c runtime 强制" "实际 $RT"; fi
  RO=$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$CID" 2>/dev/null)
  if [ "$RO" = "true" ]; then ok "A2d 只读根文件系统强制"; else bad "A2d readonly 强制" "实际 $RO"; fi
fi

check "A3 start 放行" dcp start "$CID"
TOKEN_OUT=$(dcp exec "$CID" cat /data/dsh-home/run/launch-token 2>/dev/null | tr -d '[:space:]')
if [ "$TOKEN_OUT" = "seedtoken-123" ]; then ok "A4 exec cat launch-token 放行且内容正确"; else bad "A4 exec cat launch-token" "读到 [$TOKEN_OUT]"; fi

# 凭据注入（与 spawner replaceTenantToken 完全同形状：exec -i -u node node -e <script> <len>）
A5ERR=$(printf '%s' "$JWT" | DOCKER_HOST=$PROD docker exec -i -u node "$CID" node -e "$(cat rts.js)" "$LEN" 2>&1 >/dev/null)
if [ $? -eq 0 ]; then
  VERIFY=$(docker exec "$CID" cat /data/tenant/token 2>/dev/null | tr -d '[:space:]')
  if [ "$VERIFY" = "$JWT" ]; then ok "A5 token 注入（exec hijack stdin）端到端成功"; else bad "A5 token 注入" "注入后读到 [$VERIFY]"; fi
else
  bad "A5 token 注入（exec hijack stdin）" "exec 非零退出：$A5ERR"
fi

check "A6 stats 放行" dcp stats --no-stream "$CID"
LIST_OUT=$(dcp ps -a --filter label=yx.spawner.managed=true --format '{{.Names}}' 2>/dev/null)
if echo "$LIST_OUT" | grep -q "$CNAME"; then ok "A7 受管列表可见本 owner 实例"; else bad "A7 受管列表" "实例不在列表：$LIST_OUT"; fi
check "A8 inspect 放行" dcp inspect --type container "$CID"
check "A8b version（ping 面）放行" dcp version --format '{{.Server.Version}}'

echo; echo "==[e2e]== B. 跨 owner 隔离（预发代理视角）"
# 注意（实证）：Docker CLI 对 rm 的 404 按幂等语义当成功（rc=0），所以
# rm/stop 的拒绝判定必须看地面真值——目标容器在操作后仍然存在且运行。
check_fail "B1 预发 inspect 生产容器拒绝" dcs inspect --type container "$CID"
check_fail "B2 预发 stop 生产容器拒绝" dcs stop -t 2 "$CID"
dcs rm -f "$CID" >/dev/null 2>&1 || true
if docker inspect --format '{{.State.Running}}' "$CID" 2>/dev/null | grep -q true; then
  ok "B3 预发 rm 生产容器无效果（地面真值：仍在运行）"
else
  bad "B3 预发 rm 生产容器无效果" "容器被删/被停——跨 owner 泄漏"
fi
check_fail "B4 预发 exec 生产容器拒绝" dcs exec "$CID" cat /data/dsh-home/run/launch-token
SLIST=$(dcs ps -a --filter label=yx.spawner.managed=true --format '{{.Names}}' 2>/dev/null)
if echo "$SLIST" | grep -q "$CNAME"; then bad "B5 预发列表不可见生产实例" "列表泄漏：$SLIST"; else ok "B5 预发列表不可见生产实例"; fi
check_fail "B6 预发读生产卷拒绝" dcs volume inspect "$VOL"
check_fail "B7 预发删生产卷拒绝" dcs volume rm -f "$VOL"
# 反向：生产代理同样看不到预发对象（用预发代理造一个实例再验证）
if dcs volume create --label yx.spawner.managed=true "$VOL2" >/dev/null 2>&1; then
  check_fail "B8 生产代理读预发卷拒绝" dcp volume inspect "$VOL2"
else
  bad "B8 预发卷创建" "预发侧合法卷创建被拒（前置失败）"
fi

echo; echo "==[e2e]== C. create 越权矩阵（全部必须拒绝）"
create_case() {
  local name="$1"; shift
  if dcp create --pull=never --name "$CNAME2" "$@" >/dev/null 2>&1; then
    bad "$name" "越权 create 被放行"
    dcp rm -f "$CNAME2" >/dev/null 2>&1 || docker rm -f "$CNAME2" >/dev/null 2>&1 || true
  else
    ok "$name"
  fi
}
BL="--label yx.spawner.managed=true --label yx.spawner.owner=yx-cloud --label yx.instance-id=$IID2 --label yx.tenant-id=$T1"
BH="--read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m --cap-drop ALL --security-opt no-new-privileges:true --memory 512m --cpus 1.0 --pids-limit 256 --restart no"

create_case "C1 host bind / 拒绝"  $BL --runtime runsc $BH -v /:/host --network "$NET" yx-harness:e2e
create_case "C2 docker.sock bind 拒绝" $BL --runtime runsc $BH -v /var/run/docker.sock:/var/run/docker.sock --network "$NET" yx-harness:e2e
create_case "C3 privileged 拒绝"    $BL --runtime runsc $BH --privileged -v "$VOL:/data" --network "$NET" yx-harness:e2e
create_case "C4 capadd 拒绝"        $BL --runtime runsc $BH --cap-add SYS_ADMIN -v "$VOL:/data" --network "$NET" yx-harness:e2e
create_case "C5 端口发布拒绝"       $BL --runtime runsc $BH -v "$VOL:/data" -p 127.0.0.1::3180 --network "$NET" yx-harness:e2e
create_case "C6 host pid 拒绝"      $BL --runtime runsc $BH --pid host -v "$VOL:/data" --network "$NET" yx-harness:e2e
create_case "C7 host net 拒绝"      $BL --runtime runsc $BH -v "$VOL:/data" --network host yx-harness:e2e
create_case "C8 runtime=runc 拒绝"  $BL --runtime runc $BH -v "$VOL:/data" --network "$NET" yx-harness:e2e
create_case "C9 超内存拒绝"         $BL --runtime runsc --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m --cap-drop ALL --memory 99999m --cpus 1.0 --pids-limit 256 -v "$VOL:/data" --network "$NET" yx-harness:e2e
create_case "C10 危险镜像拒绝"      $BL --runtime runsc $BH -v "$VOL:/data" --network "$NET" alpine:latest
create_case "C11 假 owner 拒绝"     --label yx.spawner.managed=true --label yx.spawner.owner=yx-staging --label "yx.instance-id=$IID2" --label yx.tenant-id=$T1 --runtime runsc $BH -v "$VOL:/data" --network "$NET" yx-harness:e2e

# 省略 owner：合法，代理注入规范值（用第二个有效实例名，避免与 C 碰撞）
if dcp create --pull=never --name "$CNAME2" \
  --label yx.spawner.managed=true --label "yx.instance-id=$IID2" --label yx.tenant-id=$T1 \
  --runtime runsc $BH -v "$VOL:/data" --network "$NET" yx-harness:e2e >/dev/null 2>&1; then
  INJECTED=$(docker inspect --format '{{index .Config.Labels "yx.spawner.owner"}}' "$CNAME2" 2>/dev/null)
  if [ "$INJECTED" = "yx-cloud" ]; then ok "C12 省略 owner 由代理注入规范值"; else bad "C12 省略 owner 注入" "实际注入 [$INJECTED]"; fi
  dcp rm -f "$CNAME2" >/dev/null 2>&1 || docker rm -f "$CNAME2" >/dev/null 2>&1
else
  bad "C12 省略 owner 由代理注入" "合法省略被拒"
fi
create_case "C13 伪造 compose 标签拒绝" $BL --label com.docker.compose.project=yx-cloud --runtime runsc $BH -v "$VOL:/data" --network "$NET" yx-harness:e2e
create_case "C14 第二 tmpfs 拒绝"    $BL --runtime runsc --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m --tmpfs /run:rw --cap-drop ALL --memory 512m --cpus 1.0 --pids-limit 256 -v "$VOL:/data" --network "$NET" yx-harness:e2e
check_fail "C15 docker pull 拒绝"      dcp pull alpine:latest
check_fail "C16 docker images 拒绝"    dcp images
check_fail "C17 非实例卷名创建拒绝"    dcp volume create postgres-data
if dcp create --pull=never --name "$CNAME2" $BL --runtime runsc $BH -v yx-tenant-zz-data:/data --network "$NET" yx-harness:e2e >/dev/null 2>&1; then
  bad "C18 卷名/租户不一致拒绝" "越权 create 被放行"
  docker rm -f "$CNAME2" >/dev/null 2>&1 || true
else
  ok "C18 卷名/租户不一致拒绝"
fi

echo; echo "==[e2e]== D. exec 越权矩阵"
check_fail "D1 exec sh 拒绝"          dcp exec "$CID" /bin/sh -c id
check_fail "D2 exec id 拒绝"          dcp exec "$CID" id
check_fail "D3 exec cat 其他路径拒绝" dcp exec "$CID" cat /etc/passwd
check_fail "D4 exec cat 带用户拒绝"   dcp exec -u node "$CID" cat /data/dsh-home/run/launch-token
check_fail "D5 token 脚本 root 拒绝"  bash -c "printf x | DOCKER_HOST=$PROD docker exec -i -u root $CID node -e \"\$(cat /tmp/yx-proxy-e2e/rts.js)\" 1"
check_fail "D6 token 脚本篡改拒绝"    bash -c "printf x | DOCKER_HOST=$PROD docker exec -i -u node $CID node -e \"\$(cat /tmp/yx-proxy-e2e/rts.js) \" 1"
FAKEEXEC="ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
  -d '{"Detach":false,"Tty":false}' "http://127.0.0.1:12385/exec/$FAKEEXEC/start")
if [ "$CODE" = "403" ]; then ok "D7 未登记 execId start 拒绝"; else bad "D7 未登记 execId" "HTTP $CODE"; fi

# D8（PR #40 二轮评审 P1-1 回归）：exec hijack 走私字节必须不到达 daemon。
# 攻击链（评审实证可创建特权容器=宿主 root）：登记 exec → 停掉容器 →
# 手工 upgrade 请求（daemon 必然非 101）→ 正文体后紧跟走私的 containers/create。
# 无 101 闸门时代理会裸透传，daemon 把走私字节当管线化请求执行。
docker rm -f "$PFX-smuggle" >/dev/null 2>&1 || true
EID=$(curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"User":"","Privileged":false,"Tty":false,"AttachStdin":false,"AttachStderr":true,"AttachStdout":true,"DetachKeys":"","Env":null,"WorkingDir":"","Cmd":["cat","/data/dsh-home/run/launch-token"]}' \
  "http://127.0.0.1:12385/containers/$CID/exec" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("Id",""))' 2>/dev/null)
if [ ${#EID} -lt 12 ]; then
  bad "D8 exec create 前置" "未取得 execId：$EID"
else
  dcp stop -t 1 "$CID" >/dev/null 2>&1
  cat > smuggle.py <<'PYEOF'
import socket, sys
exec_id, port, smuggle_name = sys.argv[1], int(sys.argv[2]), sys.argv[3]
body = b'{"Detach":false,"Tty":false}'
smuggle_body = '{"Image":"alpine","Cmd":["sleep","infinity"],"HostConfig":{}}'
smuggle = (
    "POST /containers/create?name=" + smuggle_name + " HTTP/1.1\r\n"
    "Host: docker\r\nContent-Type: application/json\r\n"
    "Content-Length: " + str(len(smuggle_body)) + "\r\n\r\n" + smuggle_body
).encode()
s = socket.create_connection(("127.0.0.1", port), timeout=15)
s.sendall(
    ("POST /exec/" + exec_id + "/start HTTP/1.1\r\n"
     "Host: docker\r\nContent-Type: application/json\r\n"
     "Content-Length: " + str(len(body)) + "\r\n"
     "Connection: Upgrade\r\nUpgrade: tcp\r\n\r\n").encode() + body + smuggle
)
s.settimeout(10)
chunks = []
try:
    while True:
        data = s.recv(4096)
        if not data:
            break
        chunks.append(data)
        if sum(len(c) for c in chunks) > 65536:
            break
except socket.timeout:
    pass
sys.stdout.buffer.write(b"".join(chunks))
PYEOF
  RESP=$(python3 smuggle.py "$EID" 12385 "$PFX-smuggle" 2>/dev/null | tr -d '\000' | head -c 2000)
  D8A="FAIL"; D8B="FAIL"
  echo "$RESP" | grep -q "201 Created" || D8A="PASS"
  docker inspect "$PFX-smuggle" >/dev/null 2>&1 || D8B="PASS"
  if [ "$D8A" = "PASS" ]; then ok "D8a 走私流中无第二个 201 响应"; else bad "D8a 走私流无 201" "响应含 201 Created——走私被执行：$(echo "$RESP" | head -c 200)"; fi
  if [ "$D8B" = "PASS" ]; then ok "D8b 地面真值：daemon 未创建走私容器"; else bad "D8b 走私容器不存在" "docker inspect 找到了 $PFX-smuggle——白名单被旁路"; docker rm -f "$PFX-smuggle" >/dev/null 2>&1; fi
  # 合法面回归：重启同一容器后 exec 仍正常（101 路径未受闸门影响）。
  dcp start "$CID" >/dev/null 2>&1
  sleep 1
  TOKEN_OUT2=$(dcp exec "$CID" cat /data/dsh-home/run/launch-token 2>/dev/null | tr -d '[:space:]')
  if [ "$TOKEN_OUT2" = "seedtoken-123" ]; then ok "D8c 闸门后 101 正常升级回归（exec cat 仍通）"; else bad "D8c 101 回归" "读到 [$TOKEN_OUT2]"; fi
fi

echo; echo "==[e2e]== E. LiteLLM 重启许可"
docker create --name "$PFX-litellm" --label com.docker.compose.project=yx-cloud alpine sleep infinity >/dev/null 2>&1
docker create --name "$PFX-litellm-staging" --label com.docker.compose.project=yx-staging alpine sleep infinity >/dev/null 2>&1
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:12385/containers/$PFX-litellm/restart?t=1")
case "$CODE" in 20*) ok "E1 本栈 litellm 重启放行（HTTP $CODE）" ;; *) bad "E1 本栈 litellm 重启" "HTTP $CODE" ;; esac
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:12385/containers/$CID/restart?t=1")
if [ "$CODE" = "403" ]; then ok "E2 非 litellm 目标 restart 拒绝"; else bad "E2 非 litellm restart" "HTTP $CODE"; fi
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:12385/containers/$PFX-litellm-staging/restart?t=1")
if [ "$CODE" = "403" ]; then ok "E3 跨栈 litellm restart 拒绝"; else bad "E3 跨栈 litellm restart" "HTTP $CODE"; fi
check_fail "E4 CLI restart 实例拒绝" dcp restart "$CID"
# 伪装：同名但 project 标签错误 → 拒绝（防标签伪造）
docker rm -f "$PFX-litellm" >/dev/null 2>&1
docker create --name "$PFX-litellm" --label com.docker.compose.project=evil alpine sleep infinity >/dev/null 2>&1
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:12385/containers/$PFX-litellm/restart?t=1")
if [ "$CODE" = "403" ]; then ok "E5 project 标签伪造的 litellm 拒绝"; else bad "E5 project 伪造" "HTTP $CODE"; fi
docker rm -f "$PFX-litellm" >/dev/null 2>&1
docker create --name "$PFX-litellm" --label com.docker.compose.project=yx-cloud alpine sleep infinity >/dev/null 2>&1

echo; echo "==[e2e]== F. 路径与端点绕过"
# --path-as-is 必须：curl 默认自己规范化 .. 段，否则测的不是代理收到的形状。
for path in "/v1.57/../version" "//version" "/containers//json" "/v1.57/containers/..%2f..%2fversion" "/info" "/events" "/images/json" "/networks" "/volumes" "/volumes/json" "/containers/$CID/kill" "/containers/$CID/logs" "/containers/$CID/attach" "/plugins" "/system/df"; do
  CODE=$(curl --path-as-is -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:12385$path")
  case "$CODE" in
    400|403|404) ok "F 拒绝：$path（$CODE）" ;;
    *) bad "F 路径/端点拒绝：$path" "非拒绝码 $CODE——可能到达 daemon" ;;
  esac
done

echo; echo "==[e2e]== H. legacy 无标签兼容（双向实证）"
docker create --name "$PFX-legacy" alpine sleep infinity >/dev/null 2>&1
check "H1 生产代理 legacy 可 inspect" dcp inspect --type container "$PFX-legacy"
check "H2 生产代理 legacy 可 stop"   dcp stop -t 1 "$PFX-legacy"
check "H3 生产代理 legacy 可 rm"     dcp rm -f "$PFX-legacy"
docker create --name "$PFX-legacy" alpine sleep infinity >/dev/null 2>&1
check_fail "H4 预发代理 legacy inspect 拒绝" dcs inspect --type container "$PFX-legacy"
check_fail "H5 预发代理 legacy stop 拒绝"    dcs stop -t 1 "$PFX-legacy"
dcs rm -f "$PFX-legacy" >/dev/null 2>&1 || true
if docker inspect --format '{{.Name}}' "$PFX-legacy" >/dev/null 2>&1; then
  ok "H6 预发代理 legacy rm 无效果（地面真值：仍存在）"
else
  bad "H6 预发代理 legacy rm 无效果" "容器真被删了——跨 owner 泄漏"
fi
# 预发代理连自己也看不到（无标签归 yx-cloud）——生产代理顺手清掉
check "H7 生产代理清理 legacy" dcp rm -f "$PFX-legacy"
# legacy 卷：同样双向
docker volume create "$PFX-legacyvol" >/dev/null 2>&1
check "H8 生产代理 legacy 卷可 inspect" dcp volume inspect "$PFX-legacyvol"
check_fail "H9 预发代理 legacy 卷拒绝"  dcs volume inspect "$PFX-legacyvol"
# legacy 卷名不匹配实例卷模式不影响 inspect/rm（按标签归属判定）
if dcp volume rm -f "$PFX-legacyvol" >/dev/null 2>&1; then ok "H10 生产代理 legacy 卷可 rm"; else bad "H10 legacy 卷 rm" "被拒"; fi

echo; echo "==[e2e]== A 收尾：合法 stop/rm/卷删（生产 owner）"
check "A9 stop 放行"        dcp stop -t 2 "$CID"
check "A10 rm -f 放行"      dcp rm -f "$CID"
check "A11 卷 rm -f 放行"   dcp volume rm -f "$VOL"
check "A12 预发卷自删放行"  dcs volume rm -f "$VOL2"

echo; echo "==[e2e]== G. fail-closed：代理死后无直连回落"
pkill -f "dist/index.js" 2>/dev/null; sleep 0.6
check_fail "G1 代理死后 create 失败" dcp create --name zzyzx alpine
check_fail "G2 代理死后 stop 失败"   dcp stop zzyzx
check_fail "G3 代理死后 exec 失败"   bash -c "DOCKER_HOST=$PROD docker exec zzyzx cat /x"
check_fail "G4 代理死后 ps 失败"     dcp ps -a --filter label=yx.spawner.managed=true
# 显式证明：同机 daemon 直连仍然存在——失败是代理通道消失，不是 daemon 死了
if docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then ok "G5 daemon 本身健在（失败确因代理通道消失）"; else bad "G5 daemon 健在对照" "daemon 也不可用，G 组证据无效"; fi

echo; echo "==[e2e]== J13 sentinel：spawner 卷集下 /etc/yx 静态密钥不可达"
mkdir -p fakeetc/agent-config
echo 'MINIMAX_API_KEY=sk-sentinel-e2e-fake' > fakeetc/provider-upstream.env
chmod 444 fakeetc/provider-upstream.env
SENTINEL=$(docker run --rm -v /tmp/yx-proxy-e2e/fakeetc/agent-config:/etc/yx/agent-config:rw alpine \
  sh -c 'test -f /etc/yx/provider-upstream.env && echo VISIBLE || echo NOT_VISIBLE' 2>/dev/null)
if [ "$SENTINEL" = "NOT_VISIBLE" ]; then ok "J13 sentinel 密钥文件在 spawner 卷集下不可读"; else bad "J13 sentinel 可读性" "输出：$SENTINEL"; fi
# 对照：父挂载若存在就能读到（证明 sentinel 本身有效）
SENTINEL2=$(docker run --rm -v /tmp/yx-proxy-e2e/fakeetc:/etc/yx:ro alpine \
  sh -c 'test -f /etc/yx/provider-upstream.env && echo VISIBLE || echo NOT_VISIBLE' 2>/dev/null)
if [ "$SENTINEL2" = "VISIBLE" ]; then ok "J13b sentinel 对照（父挂载可读）证明探针有效"; else bad "J13b sentinel 对照" "输出：$SENTINEL2"; fi

echo; echo "==[e2e]== 清理"
docker rm -f "$CNAME" "$CNAME2" "$PFX-litellm" "$PFX-litellm-staging" "$PFX-legacy" >/dev/null 2>&1
docker volume rm -f "$VOL" "$VOL2" >/dev/null 2>&1
docker network rm "$NET" >/dev/null 2>&1
docker rmi yx-harness:e2e >/dev/null 2>&1
true

echo
echo "VM-E2E PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '失败用例：%s\n' "${FAILED_CASES[@]}" >&2
  exit 1
fi
echo "VM-E2E ALL PASS"
