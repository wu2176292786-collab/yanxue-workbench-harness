#!/usr/bin/env bash
# Wave2 全链路冒烟（在云服务器仓库副本里执行）。
#
#   ./smoke.sh            完整冒烟：注册→登录→实例创建→代理→网关链→隔离矩阵
#   ./smoke.sh --quick    只做无实例层（栈健康 + 网关链 + mock 直连）
#
# 全部通过才输出 SMOKE PASS；任一失败输出明细并以非 0 退出。不产生任何真实费用。
#
# 预发复用（2026-12-21 工作包 1-5）：用环境变量切换到另一个 compose 项目
#（生产默认值不变，staging-smoke.sh 就是包一层这些变量的封装）：
#   YX_SMOKE_PROJECT       compose 项目名（默认 yx-cloud）
#   YX_SMOKE_IPBASE        tenant-net 静态 IP 前三段（默认 172.32.40）
#   YX_SMOKE_NET           tenant-net 网络名（默认 yx-tenant-net）
#   YX_SMOKE_PORT          caddy 对外端口（默认 9500；与 YX_INSTANCE_PUBLIC_PORT 对齐）
#   YX_SMOKE_ENV_FILE      spawner 密钥所在的 env 文件（默认 .env）

set -uo pipefail
cd "$(dirname "$0")"

# 内测 HTTPS+自签证书：curl 全部加 -k。云上本地跑时域名不通（DNS 记录靠用户加），
# 用 --resolve 把域名单独映射到 127.0.0.1（见 proxy_probe）。
SMOKE_PROJECT="${YX_SMOKE_PROJECT:-yx-cloud}"
SMOKE_IPBASE="${YX_SMOKE_IPBASE:-172.32.40}"
SMOKE_NET="${YX_SMOKE_NET:-yx-tenant-net}"
SMOKE_PORT="${YX_SMOKE_PORT:-9500}"
SMOKE_ENV_FILE="${YX_SMOKE_ENV_FILE:-.env}"
BASE_URL="${YX_SMOKE_BASE_URL:-https://app.anxinban.art:${SMOKE_PORT}}"
CURL="curl -k"
# 云上本地直连：app 域映射到 127.0.0.1；公网验证时设 YX_SMOKE_RESOLVE=off
SMOKE_RESOLVE="${YX_SMOKE_RESOLVE:-app.anxinban.art:${SMOKE_PORT}:127.0.0.1}"
if [ "$SMOKE_RESOLVE" != "off" ]; then
  CURL="curl -k --resolve $SMOKE_RESOLVE"
fi
PASS=0; FAIL=0
RESULTS=()

ok()   { PASS=$((PASS+1)); RESULTS+=("PASS  $1"); echo "PASS  $1"; }
bad()  { FAIL=$((FAIL+1)); RESULTS+=("FAIL  $1"); echo "FAIL  $1 — $2" >&2; }
step() { echo; echo "── $1"; }

# json_get <json> <key> —— python 单行的依赖最少方案（云机 python3.9 有 json）
jg() { python3 -c "import sys,json;d=json.load(sys.stdin);print(eval('d'+sys.argv[1]))" "$2" <<<"$1" 2>/dev/null; }

step "0 栈健康"
SPAWNER_HEALTH=$($CURL -fsS --max-time 5 "$BASE_URL/healthz" 2>/dev/null) \
  && ok "spawner /healthz" || bad "spawner /healthz" "$($CURL -sS --max-time 5 "$BASE_URL/healthz" 2>&1 | head -c 200)"

# 网关链：宿主 → gateway-front 不通（只在 tenant 网），但从 spawner 容器内验证 GW 链
MASTER_KEY="$(grep -E '^LITELLM_MASTER_KEY=' "$SMOKE_ENV_FILE" | tail -1 | cut -d= -f2)"
GW_TEST=$(docker exec -e "K=$MASTER_KEY" -e "IPBASE=${SMOKE_IPBASE}" "${SMOKE_PROJECT}-spawner-1" node -e '
const key = process.env.K;
(async () => {
  const gen = await fetch("http://" + process.env.IPBASE + ".10:4000/key/generate", {
    method: "POST",
    headers: {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    body: JSON.stringify({key_alias: "smoke-probe-" + Date.now(), max_budget: 0.01})
  });
  if (!gen.ok) { console.log("GEN_FAIL:" + gen.status); process.exit(1) }
  const {key: vk} = await gen.json();
  const chat = await fetch("http://" + process.env.IPBASE + ".10:4000/v1/chat/completions", {
    method: "POST",
    headers: {"Authorization": "Bearer " + vk, "Content-Type": "application/json"},
    body: JSON.stringify({model: "MiniMax-M3.1-Flash", messages: [{role: "user", content: "ping"}], max_tokens: 8})
  });
  const chatBody = await chat.text();
  if (!chat.ok) { console.log("CHAT_FAIL:" + chat.status + ":" + chatBody.slice(0, 200)); process.exit(1) }
  const img = await fetch("http://" + process.env.IPBASE + ".10:4000/v1/images/generations", {
    method: "POST",
    headers: {"Authorization": "Bearer " + vk, "Content-Type": "application/json"},
    body: JSON.stringify({model: "gpt-image-2.6-flare", prompt: "smoke", n: 1, size: "1024x1024"})
  });
  const imgBody = await img.text();
  if (!img.ok) { console.log("IMG_FAIL:" + img.status + ":" + imgBody.slice(0, 200)); process.exit(1) }
  if (!imgBody.includes("b64_json") && !imgBody.includes("url")) { console.log("IMG_SHAPE:" + imgBody.slice(0, 200)); process.exit(1) }
  // 用完即吊销，不留垃圾密钥
  await fetch("http://" + process.env.IPBASE + ".10:4000/key/delete", {
    method: "POST",
    headers: {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    body: JSON.stringify({keys: [vk]})
  }).catch(() => {});
  console.log("GW_CHAIN_OK")
})().catch(e => { console.log("ERR:" + e.message); process.exit(1) })
' 2>&1) || true
if [ "${GW_TEST##*$'\n'}" = "GW_CHAIN_OK" ] || echo "$GW_TEST" | grep -q GW_CHAIN_OK; then
  ok "网关链：key签发→文本(mock)→生图(mock)→吊销"
else
  bad "网关链" "$(echo "$GW_TEST" | head -c 300)"
fi

# 研学后端：实例视角（tenant 网内的容器里 curl study-backend）
STUDY_TEST=$(docker exec -e "IPBASE=${SMOKE_IPBASE}" "${SMOKE_PROJECT}-spawner-1" node -e '
fetch("http://" + process.env.IPBASE + ".11:8896/api/materials").then(r => r.json()).then(j => {
  const n = Array.isArray(j) ? j.length : (j.materials || j.items || []).length;
  console.log(n > 0 ? "STUDY_OK materials=" + n : "STUDY_EMPTY");
  process.exit(0)
}).catch(e => { console.log("ERR:" + e.message); process.exit(1) })
' 2>&1) || true
echo "$STUDY_TEST" | grep -q STUDY_OK && ok "研学后端物料目录（$(echo "$STUDY_TEST" | grep -oP 'materials=\d+')）" \
  || bad "研学后端" "$(echo "$STUDY_TEST" | head -c 200)"

if [ "${1:-}" = "--quick" ]; then
  echo; echo "── quick 模式到此结束"
  echo "PASS=$PASS FAIL=$FAIL"
  [ "$FAIL" -eq 0 ] && echo "SMOKE PASS (quick)" || echo "SMOKE FAIL"
  exit "$([ "$FAIL" -eq 0 ] && echo 0 || echo 1)"
fi

step "1 注册→登录→实例创建（两个用户）"
run_user_flow() {
  local USERNAME="$1"
  local INVITE_RAW
  INVITE_RAW=$(./invite.sh --note "smoke-$USERNAME" --uses 1 2>/dev/null | grep -oP 'YX-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}' | head -1)
  [ -n "$INVITE_RAW" ] || { echo "INVITE_FAIL"; return 1; }

  local RESP COOKIE
  RESP=$($CURL -fsS --max-time 10 -c /tmp/yx-smoke-cookie-$USERNAME.txt \
    -H "Content-Type: application/json" \
    -d "{\"inviteCode\":\"$INVITE_RAW\",\"username\":\"$USERNAME\",\"password\":\"CloudSm0ke!Passw0rd-Zx9\",\"displayName\":\"冒烟$USERNAME\"}" \
    "$BASE_URL/api/auth/register" 2>&1) || { echo "REGISTER_FAIL: $RESP"; return 1; }

  $CURL -fsS --max-time 10 -b /tmp/yx-smoke-cookie-$USERNAME.txt -c /tmp/yx-smoke-cookie-$USERNAME.txt \
    -H "Content-Type: application/json" \
    -d "{\"username\":\"$USERNAME\",\"password\":\"CloudSm0ke!Passw0rd-Zx9\"}" \
    "$BASE_URL/api/auth/login" >/dev/null 2>&1 || true

  RESP=$($CURL -fsS --max-time 60 -b /tmp/yx-smoke-cookie-$USERNAME.txt \
    -X POST -H "Content-Type: application/json" -d '{}' \
    "$BASE_URL/api/instances/ensure" 2>&1) || { echo "ENSURE_FAIL: $(echo "$RESP" | head -c 200)"; return 1; }
  echo "$RESP" | python3 -c "
import sys, json
d = json.load(sys.stdin)
inst = d.get('instance', d)
print('INSTANCE', inst.get('id', '?'), inst.get('status', '?'), inst.get('host', d.get('host','?')))
"
}

# 邀请码经项目对应的 spawner 容器生成（预发注入 yx-staging-spawner-1）
export YX_INVITE_SPAWNER_CONTAINER="${SMOKE_PROJECT}-spawner-1"

# 用户名加时间戳后缀：冒烟重复跑/账号残留不会撞名。
RUN_TAG=$(date +%m%d%H%M)
UA="smka${RUN_TAG}"
UB="smkb${RUN_TAG}"
U1_OUT=$(run_user_flow "$UA")
U2_OUT=$(run_user_flow "$UB")
echo "  user1: $U1_OUT"
echo "  user2: $U2_OUT"

if echo "$U1_OUT" | grep -q "^INSTANCE" && echo "$U2_OUT" | grep -q "^INSTANCE"; then
  ok "两用户注册→登录→实例创建"
else
  bad "用户流程" "u1=$U1_OUT u2=$U2_OUT"
  echo "FAIL=$FAIL"; echo "SMOKE FAIL"; exit 1
fi

H1=$(echo "$U1_OUT" | awk '{print $4}')
H2=$(echo "$U2_OUT" | awk '{print $4}')

step "2 代理访问（本人实例经子域）"
proxy_probe() {
  local HOST="$1" CK="$2"
  # 实例子域在 DNS 里还没有泛解析记录（用户未加）时，--resolve 映射本机；
  # 公网验证期把 YX_SMOKE_RESOLVE=off 时会走真实 DNS。
  if [ "$SMOKE_RESOLVE" = "off" ]; then
    curl -ksS --max-time 15 -b "$CK" -o /dev/null -w "%{http_code}" \
      "https://${HOST}:${SMOKE_PORT}/" 2>&1
  else
    curl -ksS --max-time 15 -b "$CK" -o /dev/null -w "%{http_code}" \
      --resolve "${HOST}:${SMOKE_PORT}:127.0.0.1" \
      "https://${HOST}:${SMOKE_PORT}/" 2>&1
  fi
}
P1=$(proxy_probe "$H1" /tmp/yx-smoke-cookie-$UA.txt)
P2=$(proxy_probe "$H2" /tmp/yx-smoke-cookie-$UB.txt)
[ "$P1" = "200" ] && ok "user1 经子域代理访问本人实例（HTTP $P1）" || bad "user1 代理访问" "HTTP $P1 host=$H1"
[ "$P2" = "200" ] && ok "user2 经子域代理访问本人实例（HTTP $P2）" || bad "user2 代理访问" "HTTP $P2 host=$H2"

step "3 多实例隔离矩阵（M3 云上复验）"
X1=$(proxy_probe "$H2" /tmp/yx-smoke-cookie-$UA.txt)
[ "$X1" = "403" ] && ok "user1 访问 user2 实例被拒（403）" || bad "跨用户隔离" "user1→user2 实例 HTTP $X1（应为 403）"
X2=$(proxy_probe "$H1" /tmp/yx-smoke-cookie-$UB.txt)
[ "$X2" = "403" ] && ok "user2 访问 user1 实例被拒（403）" || bad "跨用户隔离" "user2→user1 实例 HTTP $X2（应为 403）"
if [ "$SMOKE_RESOLVE" = "off" ]; then
  X3=$(curl -ksS --max-time 10 -o /dev/null -w "%{http_code}" "https://${H1}:${SMOKE_PORT}/" 2>&1)
else
  X3=$(curl -ksS --max-time 10 -o /dev/null -w "%{http_code}" --resolve "${H1}:${SMOKE_PORT}:127.0.0.1" "https://${H1}:${SMOKE_PORT}/" 2>&1)
fi
{ [ "$X3" = "401" ] || [ "$X3" = "403" ] || [ "$X3" = "303" ] || [ "$X3" = "302" ]; } \
  && ok "未登录访问实例被拒/跳转（HTTP $X3）" || bad "未登录访问" "HTTP $X3"

# 容器层：实例互访（nftables 应拒绝）
INST_NET_TEST=$(docker ps --filter "label=yx.spawner.managed=true" --filter "network=${SMOKE_NET}" --format '{{.Names}}' | head -2)
INST1=$(echo "$INST_NET_TEST" | sed -n 1p)
INST2=$(echo "$INST_NET_TEST" | sed -n 2p)
if [ -n "$INST1" ] && [ -n "$INST2" ] && [ "$INST1" != "$INST2" ]; then
  IP2=$(docker inspect -f '{{with index .NetworkSettings.Networks "'"$SMOKE_NET"'"}}{{.IPAddress}}{{end}}' "$INST2" 2>/dev/null)
  # 实例间互访：应该失败（connection timeout/refused）
  ISO=$(docker exec -e "IPBASE=${SMOKE_IPBASE}" "$INST1" node -e "
const ctl = new AbortController(); setTimeout(() => ctl.abort(), 4000);
fetch('http://$IP2:3180/', {signal: ctl.signal})
  .then(() => { console.log('REACHABLE'); process.exit(0) })
  .catch(() => { console.log('BLOCKED'); process.exit(0) })
" 2>/dev/null)
  if [ "${YX_SMOKE_SKIP_L2:-0}" = "1" ]; then
    # 如实说明缺口：跳过不是因为不可测，而是预发有意不配 nftables
    #（表名全局唯一会覆盖生产），实例间网络层互访在预发确实未隔离。
    echo "SKIP  实例1→实例2 二层（nftables）用例——本环境无 nftables，实例二层互访未隔离（YX_SMOKE_SKIP_L2=1）；该断言必须在生产发布窗口内跑未跳过冒烟验证"
  else
    [ "$ISO" = "BLOCKED" ] && ok "实例1→实例2 网络层不可达（nftables）" || bad "实例网络隔离" "实例1→实例2: $ISO（应为 BLOCKED）"
  fi

  # 实例→公网：internal 网络应不可达
  NET_OUT=$(docker exec "$INST1" node -e "
const ctl = new AbortController(); setTimeout(() => ctl.abort(), 4000);
fetch('https://1.1.1.1/', {signal: ctl.signal})
  .then(() => { console.log('REACHABLE'); process.exit(0) })
  .catch(() => { console.log('BLOCKED'); process.exit(0) })
" 2>/dev/null)
  [ "$NET_OUT" = "BLOCKED" ] && ok "实例→公网不可达（internal tenant-net）" || bad "实例出站隔离" "实例→公网: $NET_OUT（应为 BLOCKED）"

  # 实例→网关：必须可达（任何 HTTP 状态都算连通）
  GW_IN=$(docker exec -e "IPBASE=${SMOKE_IPBASE}" "$INST1" node -e "
fetch('http://'+process.env.IPBASE+'.10:4000/v1/models').then(r => { console.log('REACHABLE:' + r.status); process.exit(0) })
  .catch(e => { console.log('BLOCKED:' + e.message.slice(0,80)); process.exit(0) })
" 2>/dev/null)
  echo "$GW_IN" | grep -q REACHABLE && ok "实例→网关前端可达" || bad "实例→网关" "$GW_IN"

  # bwrap 存活检查（Path B 终证）：seccomp/bwrap 已部署即可验证，与 nftables
  # 无关——不随 --skip-l2 跳过（PR #33 返修 P2-1：预发也必须测到它）。
  BWRAP=$(docker exec "$INST1" bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- /bin/true 2>&1 && echo BWRAP_OK || echo BWRAP_FAIL)
  echo "$BWRAP" | grep -q BWRAP_OK && ok "实例内 bwrap 存活（Path B seccomp 生效）" || bad "bwrap" "$BWRAP"
else
  bad "实例容器发现" "inst1=$INST1 inst2=$INST2"
fi

step "4 结果"
printf '%s\n' "${RESULTS[@]}"
echo
echo "PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
  echo "SMOKE PASS"
  exit 0
else
  echo "SMOKE FAIL"
  exit 1
fi
