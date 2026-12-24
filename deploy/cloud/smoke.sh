#!/usr/bin/env bash
# Wave2 全链路冒烟（在云服务器仓库副本里执行）。
#
#   ./smoke.sh            完整冒烟：注册→登录→实例创建→代理→网关链→隔离矩阵
#   ./smoke.sh --quick    只做无实例层（栈健康 + 网关接线 + 研学后端）
#   ./smoke.sh --llm-chain [--quick]   追加真实上游探针（见下，生产配置下真实计费）
#
# 全部通过才输出 SMOKE PASS；任一失败输出明细并以非 0 退出。
#
# ── 费用语义（2026-12-21 PR #31 评审 P1 返修）──────────────────────────────
#
# 默认（不带 --llm-chain）零模型调用：网关链只做「接线验证」——用 master key
# 签发/吊销一把临时虚拟密钥并读取模型清单。key 签发只写 LiteLLM 数据库、
# 不触任何上游模型，证明的是「管理面认证 + 密钥账本 + 模型配置」三层接线活着；
# 真正的「预留+结算计量证据」验证是 billing-gate 的职责（mock 装配零费用，
# 见 billing-gate/README），不在本冒烟重复。
#
# --llm-chain 是显式付费探针：向真实上游发一次文本请求（max_tokens=8）和一次
# 1024×1024 生图。生产配置下这是真实计费调用（仓库红线「测试不生图」），只在
# 运维明确要验证真实上游链路时手工加这个开关——它绝不是默认值，也不是
# release.sh 的默认冒烟形态。调用前先静态断言计量接线在场：容器内经
# python3 输出 JSON 结构化取值（不靠 echo 拼接/分隔符切分——URL 自带
# 分隔符的帧错位与 dash echo 八进制转义在结构上都不存在）；严格单帧
# 协议——捕获 stdout 必须恰好一行且以 METERJSON: 开头，前置/后置 noise、
# 多帧、伪造帧全部失败关闭（故意不容忍 banner，闸的严格性优于兼容性）；
# 8 秒看门狗超时（docker exec/python3 挂起不无限阻塞）。宿主校验
# YX_BUDGET_URL 是 scheme http(s)+非空 host+端口可解析+无 query/fragment
# 的 URL 且只含 ASCII 可见字符（0x21-0x7e）、YX_BUDGET_TOKEN 非空且同
# 字符集——格式白名单比真实钩子 yanxue_guard 的 strip 判定更强：
# Unicode 空白、零宽字符、夹心空白、尾随换行全部拒绝（畸形秘密早拒）；
# 断言不过立即以非零退出，付费请求一个都不发（selftest 场景 19 用本地
# 观测端点断言零到达，注入矩阵含 ASCII/Unicode 空白、帧错位分隔符、
# stdout 污染、挂起与 locale 变体）。
# 注意这条断言零成本但抓不住「接线在而运行中失灵」——那个层次只有
# billing-gate 的证据断言能覆盖。
#
# ── 预发复用（2026-12-21 工作包 1-5）────────────────────────────────────
# 用环境变量切换到另一个 compose 项目（生产默认值不变，staging-smoke.sh
# 就是包一层这些变量的封装）：
#   YX_SMOKE_PROJECT       compose 项目名（默认 yx-cloud）
#   YX_SMOKE_IPBASE        tenant-net 静态 IP 前三段（默认 172.32.40）
#   YX_SMOKE_NET           tenant-net 网络名（默认 yx-tenant-net）
#   YX_SMOKE_PORT          caddy 对外端口（默认 9500；与 YX_INSTANCE_PUBLIC_PORT 对齐）
#   YX_SMOKE_ENV_FILE      spawner 密钥所在的 env 文件（默认 .env）
# 预发下 --llm-chain 打的是 mock 上游，零真实计费；生产下仍是付费探针。

set -uo pipefail
cd "$(dirname "$0")"

LLM_CHAIN=0
QUICK=0
for a in "$@"; do
  case "$a" in
    --llm-chain) LLM_CHAIN=1 ;;
    --quick) QUICK=1 ;;
  esac
done

# 内测 HTTPS+自签证书：curl 全部加 -k。云上本地跑时域名不通（DNS 记录靠用户加），
# 用 --resolve 把域名单独映射到 127.0.0.1（见 proxy_probe）。
SMOKE_PROJECT="${YX_SMOKE_PROJECT:-yx-cloud}"
SMOKE_IPBASE="${YX_SMOKE_IPBASE:-172.32.40}"
SMOKE_NET="${YX_SMOKE_NET:-yx-tenant-net}"
SMOKE_PORT="${YX_SMOKE_PORT:-9500}"
SMOKE_ENV_FILE="${YX_SMOKE_ENV_FILE:-.env}"
# 计量接线断言的 litellm 容器随项目走（--llm-chain 段在变量区之后就用到）
export YX_SMOKE_LITELLM_CONTAINER="${YX_SMOKE_LITELLM_CONTAINER:-${SMOKE_PROJECT}-litellm-1}"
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
# ── spawner 有界就绪等待（2026-12-22 Lima staging 排练发现 #6，真实生产 bug）──
# 任何重建 spawner 容器的发布（release.sh deploy→smoke 衔接、staging-up.sh
# --build 之后立刻 smoke）都会撞上 spawner 的启动窗口：首个请求拿到空响应/
# 连接被拒，冒烟一次判定 FAIL，release.sh 因此把一次其实成功的发布记成
# 失败（排练实证；约 1 分钟后手工重跑同一 smoke 即 PASS）。
# 修法：就绪探针有界轮询——只针对「启动就绪」这一件事，就绪后的功能用例
# 仍严格一次判定，不放宽。超时仍然 FAIL（计数照常、整体非零退出），并给出
# 最后一次失败原因——等待不是放宽，绝不降级成跳过或放行。
# 超时/间隔可用环境变量覆盖（selftest 用），默认值针对真实冷启动窗口。
SPAWNER_READY_TIMEOUT="${YX_SMOKE_SPAWNER_READY_TIMEOUT:-90}"
SPAWNER_READY_INTERVAL="${YX_SMOKE_SPAWNER_READY_INTERVAL:-2}"
spawner_ready=0
last_health_err=""
ready_deadline=$(( $(date +%s) + SPAWNER_READY_TIMEOUT ))
waited=0
while true; do
  # -f 保留：HTTP 错误状态（503 等）同样是「未就绪」——只认 2xx 才算就绪；
  # 但 <head> 截断保留诊断用 stderr（连接被拒/超时/HTTP 状态都在里面）。
  probe_err="$($CURL -fsS --max-time 5 -o /dev/null "$BASE_URL/healthz" 2>&1)"
  if [ -z "$probe_err" ]; then
    spawner_ready=1
    break
  fi
  last_health_err="$probe_err"
  now=$(date +%s)
  if [ "$now" -ge "$ready_deadline" ]; then
    break
  fi
  if [ "$waited" = 0 ]; then
    echo "  spawner 尚未就绪（${probe_err%%$'\n'*}）——等待启动窗口，最多约 ${SPAWNER_READY_TIMEOUT}s（每次探测超时上限 5s）…"
  fi
  sleep "$SPAWNER_READY_INTERVAL"
  waited=$((waited + SPAWNER_READY_INTERVAL))
done
if [ "$spawner_ready" = 1 ]; then
  ok "spawner /healthz$([ "$waited" -gt 0 ] && echo "（等待 ${waited}s 后就绪）")"
else
  bad "spawner /healthz" "等待 ${SPAWNER_READY_TIMEOUT}s 仍未就绪，最后一次失败：$(printf '%s' "$last_health_err" | head -c 200)"
fi

# 网关链：宿主 → gateway-front 不通（只在 tenant 网），但从 spawner 容器内验证 GW 链。
# 默认只做零费用接线验证（key 签发/吊销 + 模型清单）；真实上游探针只在 --llm-chain 下运行。
# 预发复用：密钥文件与容器名/IP 前缀经 YX_SMOKE_* 切换（生产默认值不变）。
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
  // 模型清单：证明模型配置加载（读操作，零费用）
  const models = await fetch("http://" + process.env.IPBASE + ".10:4000/v1/models", {
    headers: {"Authorization": "Bearer " + vk}
  });
  if (!models.ok) { console.log("MODELS_FAIL:" + models.status); process.exit(1) }
  // 用完即吊销，不留垃圾密钥
  const del = await fetch("http://" + process.env.IPBASE + ".10:4000/key/delete", {
    method: "POST",
    headers: {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    body: JSON.stringify({keys: [vk]})
  }).catch(() => null);
  if (!del || !del.ok) { console.log("DEL_FAIL"); process.exit(1) }
  console.log("GW_WIRING_OK")
})().catch(e => { console.log("ERR:" + e.message); process.exit(1) })
' 2>&1) || true
if grep -q GW_WIRING_OK <<<"$GW_TEST"; then
  ok "网关接线：key签发→模型清单→吊销（零模型调用）"
else
  bad "网关接线" "$(echo "$GW_TEST" | head -c 300)"
fi

# ── 真实上游探针（仅 --llm-chain；生产配置下真实计费）────────────────────
# 探针前的计量接线静态断言：litellm 容器环境必须带预算钩子接线——缺失时
# 即便请求成功也是「计量裸接线」事故形态（billing-gate 的事故注入演示同款），
# 不许拿真实费用去验证一条本来就不计费的链。
if [ "$LLM_CHAIN" = "1" ]; then
  step "0b 真实上游探针（--llm-chain，生产配置下真实计费）"
  # 容器取值协议（评审四轮 P1 + 五轮 P2 返修）：
  # - 绝不用 echo 拼接+字符切分——URL 自带分隔符时字段错位、空 token 被错位成
  #   「非空 token」假绿放行；dash echo 还把字面 \174 转义成 |。容器内 python3
  #   输出 json.dumps 结构化数组，分隔符与 echo 转义两类问题在结构上不存在。
  # - 严格单帧（五轮 P2-1）：捕获 stdout 经 splitlines() 必须恰好一行且以
  #   METERJSON: 开头——前置/后置 noise、多帧、伪造合法帧全部失败关闭。
  #   这故意改变了「容忍 banner」的行为：闸的严格性优于兼容性，容器内
  #   python3 -c 本来就没有理由输出任何其他内容。
  # - 有限超时（五轮 P2-2）：subprocess timeout=8 看门狗，docker exec/python3
  #   挂起时 8 秒非零拒绝，不像其余 curl 有 --max-time 而这里无限挂住。
  #   python3 是部署链既有硬依赖，用它做看门狗保证 macOS 自测可移植。
  # 校验（同一 python 程序内完成）：urlsplit scheme∈{http,https} + hostname
  # 非空 + 端口可解析 + host 字符集校验（IPv6 方括号或 DNS 标签规则）+
  # base URL 不带 query/fragment + 全串限 ASCII 可见集 0x21-0x7e；
  # token 非空同字符集——比真实钩子 yanxue_guard 的 strip 判定更强：
  # Unicode 空白/零宽字符/夹心空白/尾随换行全部拒绝（json.dumps 保留换行，
  # 不再被命令替换静默剥离）。
  if ! python3 - <<'PYEOF' 2>/dev/null
import json
import os
import subprocess
import sys
from urllib.parse import urlsplit

CONTAINER_SNIPPET = (
    "import json, os\n"
    'print("METERJSON:" + json.dumps([os.environ.get("YX_BUDGET_URL") or "", os.environ.get("YX_BUDGET_TOKEN") or ""]))\n'
)

try:
    proc = subprocess.run(
        ["docker", "exec", os.environ.get("YX_SMOKE_LITELLM_CONTAINER", "yx-cloud-litellm-1"), "python3", "-c", CONTAINER_SNIPPET],
        capture_output=True, text=True, timeout=8,
    )
except Exception:
    sys.exit(1)  # docker 不存在/exec 无法启动/超时——一律失败关闭
if proc.returncode != 0:
    sys.exit(1)

# 严格单帧协议：恰好一行且以唯一标记开头。任何 banner/warning/多帧/伪造
# 都失败关闭——逐行扫描取最后匹配的 last-wins 语义会让后置伪造帧覆盖
# 真实非法值（评审五轮实测假绿），这种「兼容」不要。
lines = proc.stdout.splitlines()
if len(lines) != 1 or not lines[0].startswith("METERJSON:"):
    sys.exit(1)
try:
    pair = json.loads(lines[0][len("METERJSON:"):])
except Exception:
    sys.exit(1)
if not (isinstance(pair, list) and len(pair) == 2
        and isinstance(pair[0], str) and isinstance(pair[1], str)):
    sys.exit(1)
url, tok = pair

visible_ascii = lambda s: all(0x21 <= ord(c) <= 0x7E for c in s)
try:
    parts = urlsplit(url)
except Exception:
    sys.exit(1)
if parts.scheme not in ("http", "https") or not parts.hostname:
    sys.exit(1)
try:
    parts.port
except ValueError:
    sys.exit(1)  # 畸形端口（非数字/越界/混入分隔符碎片）在 .port 上抛错
# 尾随空端口（http://spawner: / http://[::1]:）：.port 返回 None 不抛错，
# 但空端口子组件没有合法用途，按错误配置拒绝。
hostport = parts.netloc.rsplit("@", 1)[-1]
if hostport.startswith("["):
    bracket_end = hostport.find("]")
    after = hostport[bracket_end + 1:] if bracket_end != -1 else ""
    if after == ":":
        sys.exit(1)
elif hostport.endswith(":"):
    sys.exit(1)
# userinfo 里的字面 @ 违反 RFC（必须百分号编码）——urlsplit 按最后一个 @
# 切分静默容忍，按错误配置拒绝。
if "@" in (parts.username or "") or "@" in (parts.password or ""):
    sys.exit(1)
# base URL 是端点不是请求——query/fragment 没有合法用途，拒绝（评审五轮 P3-1）
if parts.query or parts.fragment:
    sys.exit(1)
# host 字符集：含冒号的是 IPv6 字面量，信任 urlsplit 的括号/冒号解析；
# 其余按 DNS 标签规则（ASCII 字母数字开头结尾、中间可含连字符、标签间点
# 分隔——punycode xn-- 形态天然符合）——|、\、%、.. 等畸形碎片一律拒绝。
# userinfo 里允许百分号编码（合法形态，评审认可）。
host = parts.hostname
if ":" not in host:
    labels = host.split(".")
    label_ok = all(
        len(lb) > 0 and lb[0].isalnum() and lb[-1].isalnum()
        and all((c.isalnum() and ord(c) < 128) or c == "-" for c in lb)
        for lb in labels
    )
    if not label_ok:
        sys.exit(1)
if not url or not visible_ascii(url):
    sys.exit(1)
if not tok or not visible_ascii(tok):
    sys.exit(1)
PYEOF
  then
    bad "计量接线" "litellm 容器的 YX_BUDGET_URL/YX_BUDGET_TOKEN 缺失、为空、含空白/控制/非 ASCII 字符、URL 非 http(s) 合法格式、容器取值不可解析/非严格单帧或取值超时（8s）——真实探针会裸跑不计费。拒绝发起探针，付费请求零发出"
    echo "FAIL=$FAIL"; echo "SMOKE FAIL（计量接线缺失，--llm-chain 探针未发出任何请求）"
    exit 1
  fi
  ok "计量接线在场（litellm 钩子预算配置通过 JSON 严格单帧+格式白名单——运行态证据归 billing-gate）"
  LLM_TEST=$(docker exec -e "K=$MASTER_KEY" -e "IPBASE=${SMOKE_IPBASE}" "${SMOKE_PROJECT}-spawner-1" node -e '
const key = process.env.K;
(async () => {
  let vk = null;
  // 失败走 throw 不走 process.exit——process.exit 同步终止，finally 不执行
  //（第一轮修法踩坑点）；throw 先过 finally 再落到外层 catch 统一退出。
  const die = (msg) => { console.log(msg); throw new Error("probe-abort"); };
  try {
    const gen = await fetch("http://" + process.env.IPBASE + ".10:4000/key/generate", {
      method: "POST",
      headers: {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
      body: JSON.stringify({key_alias: "smoke-llm-probe-" + Date.now(), max_budget: 0.01})
    });
    if (!gen.ok) die("GEN_FAIL:" + gen.status);
    vk = (await gen.json()).key;
    const chat = await fetch("http://" + process.env.IPBASE + ".10:4000/v1/chat/completions", {
      method: "POST",
      headers: {"Authorization": "Bearer " + vk, "Content-Type": "application/json"},
      body: JSON.stringify({model: "MiniMax-M3.1-Flash", messages: [{role: "user", content: "ping"}], max_tokens: 8})
    });
    const chatBody = await chat.text();
    if (!chat.ok) die("CHAT_FAIL:" + chat.status + ":" + chatBody.slice(0, 200));
    const img = await fetch("http://" + process.env.IPBASE + ".10:4000/v1/images/generations", {
      method: "POST",
      headers: {"Authorization": "Bearer " + vk, "Content-Type": "application/json"},
      body: JSON.stringify({model: "gpt-image-2.6-flare", prompt: "smoke", n: 1, size: "1024x1024"})
    });
    const imgBody = await img.text();
    if (!img.ok) die("IMG_FAIL:" + img.status + ":" + imgBody.slice(0, 200));
    if (!imgBody.includes("b64_json") && !imgBody.includes("url")) die("IMG_SHAPE:" + imgBody.slice(0, 200));
    console.log("LLM_CHAIN_OK")
  } finally {
    // finally 语义吊销（评审二轮 P3）：chat/img 任何一步失败或抛错时
    // 临时虚拟密钥也必须吊销——此前只在成功路径 delete，探针失败会在
    // 密钥账本上留 max_budget=0.01 的孤儿测试密钥。
    if (vk) {
      await fetch("http://" + process.env.IPBASE + ".10:4000/key/delete", {
        method: "POST",
        headers: {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        body: JSON.stringify({keys: [vk]})
      }).catch(() => {});
    }
  }
})().catch(e => {
  if (e.message !== "probe-abort") console.log("ERR:" + e.message);
  process.exit(1)
})
' 2>&1) || true
  if grep -q LLM_CHAIN_OK <<<"$LLM_TEST"; then
    ok "真实上游探针：文本+生图各一次（真实计费，操作人显式 --llm-chain）"
  else
    bad "真实上游探针" "$(echo "$LLM_TEST" | head -c 300)"
  fi
fi

# 研学后端：实例视角（tenant 网内的容器里 curl study-backend）
STUDY_TEST=$(docker exec -e "IPBASE=${SMOKE_IPBASE}" "${SMOKE_PROJECT}-spawner-1" node -e '
fetch("http://" + process.env.IPBASE + ".11:8896/api/materials").then(r => r.json()).then(j => {
  const n = Array.isArray(j) ? j.length : (j.materials || j.items || []).length;
  console.log(n > 0 ? "STUDY_OK materials=" + n : "STUDY_EMPTY");
  process.exit(0)
}).catch(e => { console.log("ERR:" + e.message); process.exit(1) })
' 2>&1) || true
grep -q STUDY_OK <<<"$STUDY_TEST" && ok "研学后端物料目录（$(echo "$STUDY_TEST" | grep -oE 'materials=[0-9]+')）" \
  || bad "研学后端" "$(echo "$STUDY_TEST" | head -c 200)"

if [ "$QUICK" = "1" ]; then
  echo; echo "── quick 模式到此结束"
  echo "PASS=$PASS FAIL=$FAIL"
  [ "$FAIL" -eq 0 ] && echo "SMOKE PASS (quick)" || echo "SMOKE FAIL"
  exit "$([ "$FAIL" -eq 0 ] && echo 0 || echo 1)"
fi

step "1 注册→登录→实例创建（两个用户）"
run_user_flow() {
  local USERNAME="$1"
  local INVITE_RAW
  INVITE_RAW=$(./invite.sh --note "smoke-$USERNAME" --uses 1 2>/dev/null | grep -oE 'YX-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}' | head -1)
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

if grep -q "^INSTANCE" <<<"$U1_OUT" && grep -q "^INSTANCE" <<<"$U2_OUT"; then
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
  grep -q REACHABLE <<<"$GW_IN" && ok "实例→网关前端可达" || bad "实例→网关" "$GW_IN"

  # bwrap 存活检查（Path B 终证）：seccomp/bwrap 已部署即可验证，与 nftables
  # 无关——不随 --skip-l2 跳过（PR #33 返修 P2-1：预发也必须测到它）。
  BWRAP=$(docker exec "$INST1" bwrap --ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent -- /bin/true 2>&1 && echo BWRAP_OK || echo BWRAP_FAIL)
  grep -q BWRAP_OK <<<"$BWRAP" && ok "实例内 bwrap 存活（Path B seccomp 生效）" || bad "bwrap" "$BWRAP"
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
