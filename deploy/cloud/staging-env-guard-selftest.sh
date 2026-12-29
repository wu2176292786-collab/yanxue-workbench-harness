#!/usr/bin/env bash
# 预发隔离守卫自测（PR #33 返修 P1-2 + 二审阻断项的负例测试，合并门禁一部分）。
#
#   bash staging-env-guard-selftest.sh        # 全部用例
#
# 覆盖（二审点名 + 三审 P2-1/P2-2/P3-2）：
#   A. 复制生产 .env 全量 canary → init rc=0 + 渲染 13 服务 + 密钥全独立 +
#      A5 服务不存在 + 付费端点全 mock
#   B. dotenv 合法异形（export 前缀 / 等号空格 / 引号）注入 → 规范化纠正
#   C. 重复键 / 语法畸形 → 拒绝启动（非零退出）
#   D. shell 导出非 YX_ 变量（LITELLM_MASTER_KEY / COMPOSE_PROFILES）→
#      env -i 屏蔽（含对照组证明穿透真实存在）
#   E. HOST_ROOT 含 .. 逃逸段（yx-staging/../prod-sentinel）→ 拒绝
#   F. shell 导出 YX_ 隔离变量 → env -i 屏蔽
#   G. 宿主树 provider-upstream.env 每次 up 强制重写为 mock
#   H. 归类表覆盖完整性（compose 新增变量未归类即失败）
#   I. 「引号值+行尾注释」四种形态（双/单引号+注释、简单引号、# 在引号内）
#      → 解析正确 + canonical 写回 + compose 渲染 rc0（三审 P2-1）
#   J. 受损生成物（旧版双层引号坏值）重跑 init 自愈（三审 P2-1）
#   K. release-manifest.staging.env 注入（A5/master/owner）→ 白名单校验拒绝
#      （对照组穿透实证 + 合法清单不误伤，三审 P2-2）
#   L. 未归类新 compose 变量 → 运行时 coverage 检查拦下 staging-up --init
#      （三审 P3-2）
#
# 需要：bash 4+、python3、docker compose（config 渲染不需要 daemon 在线）。
# 不启动任何容器、不连网络、零费用。

set -euo pipefail
cd "$(dirname "$0")"

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "PASS  $1"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL  $1 —— $2"; }

TMP="$(mktemp -d /tmp/yx-staging-guard-test.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

# 搭最小可跑仓库副本（staging-up.sh 需要 REPO_ROOT 下的这些路径）
mkdir -p "$TMP/repo/deploy/cloud" "$TMP/repo/deploy/security" "$TMP/repo/deploy/gateway/hooks"
cp staging-up.sh staging-env-guard.sh staging-env-write.py docker-compose.yml lib-certs.sh "$TMP/repo/deploy/cloud/"
cp ../security/seccomp-bwrap.json "$TMP/repo/deploy/security/" 2>/dev/null || echo '{}' > "$TMP/repo/deploy/security/seccomp-bwrap.json"
echo '# test config' > "$TMP/repo/deploy/gateway/litellm-config.yaml"
cp prepare-proof-env.py "$TMP/repo/deploy/cloud/" 2>/dev/null || true
# 渲染需要预发独立清单（镜像变量）；占位值即可，config 不拉镜像
mkdir -p "$TMP/repo/deploy/cloud/a5-vkey-placeholder"
cat > "$TMP/repo/deploy/cloud/release-manifest.staging.env" <<'EOF'
YX_LITELLM_IMAGE=yx-litellm:test
YX_SPAWNER_IMAGE=yx-spawner:test
YX_RADAR_IMAGE=yx-radar:test
YX_GATEWAY_FRONT_IMAGE=yx-gateway-front:test
YX_WEB_PROXY_IMAGE=yx-web-proxy:test
YX_BROWSER_IMAGE=yx-browser:test
YX_STUDY_BACKEND_IMAGE=yx-study-backend:test
YX_STUDY_PRESS_IMAGE=yx-study-press:test
YX_PHOTO_DECK_IMAGE=yx-photo-deck:test
YX_DOCKER_PROXY_IMAGE=yx-docker-api-proxy:test
YX_A5_KEYDIR_BIND_SOURCE=./a5-vkey-placeholder
EOF

VALID_ROOT="$TMP/yx-staging-host"
# canonical 形态（macOS /tmp→/private/tmp 符号链接会被 staging-up 的 realpath 解析，
# 断言必须按 canonical 值比对——这正是二审 2-3 修复的直接效果）
VALID_ROOT_CANON="$(python3 -c "import os,sys;print(os.path.realpath(sys.argv[1]))" "$VALID_ROOT")"

# 初始化一次，拿到合法基线 .env.staging
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  bash staging-up.sh --init >/dev/null 2>&1 || { echo "BOOTSTRAP_INIT_FAILED"; exit 1; }
) || { echo "FAIL  基线初始化失败——后续用例无意义"; echo "PASS=$PASS FAIL=1"; exit 1; }

# ── 用例 A：复制生产 .env 全量 canary → 密钥独立 + A5 不存在 + 付费 mock ──
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  # 合成生产 .env canary（对齐二审实测形态：A5 全开、profile 激活、付费端点齐全）
  cat > /tmp/prod-canary.env <<'CANARY'
YX_SPAWNER_PG_PASSWORD=prod-canary-pg-pass
YX_LITELLM_PG_PASSWORD=prod-canary-litellm-pg
YX_REDIS_PASSWORD=prod-canary-redis
LITELLM_MASTER_KEY=sk-prod-canary-master
YX_SESSION_SECRET=prod-canary-session-secret
YX_TENANT_TOKEN_SECRET=prod-canary-tenant-token
YX_BROWSER_PROOF_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  # gitleaks:allow —— 合成 canary 测试件，不是密钥
YX_PLATFORM_CONFIG_TOKEN=prod-canary-platform-token
YX_BROWSER_TOKEN=prod-canary-browser-token
YX_BROWSER_PROXY_TOKEN=prod-canary-proxy-token
YX_DECK_INTERNAL_SECRET=prod-canary-deck-secret
YX_BUDGET_TOKEN=prod-canary-budget-token
YX_A5_PILOT_ON=1
COMPOSE_PROFILES=a5-pilot
YX_STUDENT_A5_PAID_PILOT_ON=1
YX_A5_BROWSER_PROOF_KEY=abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789  # gitleaks:allow —— 合成 canary 测试件，不是密钥
YX_A5_DISPATCH_SECRET=prod-canary-a5-dispatch
YX_A5_PILOT_USER_ID=prod-canary-user
YX_A5_PILOT_TENANT_ID=prod-canary-tenant
YX_A5_PILOT_INSTANCE_ID=prod-canary-inst
YX_STUDIO_LLM_KEY=prod-studio-llm-canary-key
YX_DECK_LLM_KEY=prod-paid-llm-canary-key
YX_DECK_LLM_BASE=https://prod-paid-llm.example/v1
YX_SEARCH_UPSTREAM_BASE=http://prod.internal-rag.example
YX_USD_PER_CNY=0.1390
CANARY
  cp /tmp/prod-canary.env .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 || { echo "INIT_FAILED"; exit 0; }
  # 渲染统计
  OUT="$(. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json 2>/dev/null)" || { echo "RENDER_FAILED"; exit 0; }
  echo "$OUT" | python3 -c "
import sys, json
cfg = json.load(sys.stdin)
svcs = sorted(cfg.get('services', {}).keys())
print('SERVICE_COUNT', len(svcs))
print('HAS_A5', any('a5' in s for s in svcs))
env = cfg['services'].get('spawner', {}).get('environment', {})
leaks = []
canaries = ['prod-canary', 'prod-paid-llm', 'prod-studio-llm', 'prod.internal-rag', 'sk-prod-canary']
for svc, body in cfg['services'].items():
    for k, v in (body.get('environment') or {}).items():
        s = str(v)
        if any(c in s for c in canaries):
            leaks.append(f'{svc}.{k}')
print('LEAKS', ','.join(leaks) if leaks else 'none')
sb = cfg['services'].get('study-backend', {}).get('environment', {})
print('STUDIO_LLM', sb.get('STUDIO_LLM_API_KEY', '?'))
print('PAID_PILOT', sb.get('YX_STUDENT_A5_PAID_PILOT_ON', 'unset'))
wp = cfg['services'].get('web-proxy', {}).get('environment', {})
print('SEARCH_UPSTREAM', wp.get('YX_SEARCH_UPSTREAM_BASE', '?'))
# pin 密钥独立性（与 canary 不同即可，不要求随机性证明）
print('SESSION_SECRET', env.get('YX_SESSION_SECRET', '?'))
print('MASTER_KEY', (cfg['services'].get('litellm', {}).get('environment', {}) or {}).get('LITELLM_MASTER_KEY', '?'))
"
) > "$TMP/caseA.out" 2>&1 || true
cat "$TMP/caseA.out" | grep -v "^ Container\|^$" | head -12

A_COUNT=$(grep -oE 'SERVICE_COUNT [0-9]+' "$TMP/caseA.out" | head -1 | awk '{print $2}')
if [ "${A_COUNT:-0}" = "16" ] \
   && grep -q "HAS_A5 False" "$TMP/caseA.out" \
   && grep -q "LEAKS none" "$TMP/caseA.out" \
   && grep -q "STUDIO_LLM mock-upstream-key" "$TMP/caseA.out" \
   && grep -q "SEARCH_UPSTREAM http://mock-upstream" "$TMP/caseA.out" \
   && grep -q "PAID_PILOT $" "$TMP/caseA.out" \
   && ! grep -q "SESSION_SECRET prod-canary" "$TMP/caseA.out" \
   && ! grep -q "MASTER_KEY sk-prod-canary" "$TMP/caseA.out"; then
  ok "复制生产全量 canary .env：16 服务、密钥全独立、A5 不存在、付费端点全 mock"
else
  bad "生产 canary 复制隔离" "$(cat "$TMP/caseA.out" | grep -E 'SERVICE_COUNT|HAS_A5|LEAKS|STUDIO|SEARCH|PAID|SESSION|MASTER' | head -8 | tr '\n' ' ')"
fi

# ── 用例 B：dotenv 合法异形注入（export 前缀 / 空格 / 引号）──
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  # 先恢复合法基线再注入异形（case A 的 .env.staging 已是生成物，追加异形行）
  {
    echo 'export YX_HOST_ETC=/etc/yx-evil'
    echo 'YX_NET_PREFIX = yx-evil'
    echo 'YX_INSTANCE_OWNER="yx-evil"'
  } >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 || { echo "INIT_FAILED_B"; exit 0; }
  for k in YX_HOST_ETC YX_NET_PREFIX YX_INSTANCE_OWNER; do
    grep -E "^${k}=" .env.staging | tail -1
  done
  # 异形行不得残留
  grep -cE "^export YX_HOST_ETC|^YX_NET_PREFIX =|^YX_INSTANCE_OWNER=\"" .env.staging || echo "0"
) > "$TMP/caseB.out" 2>&1 || true
if grep -q "^YX_HOST_ETC=${VALID_ROOT_CANON}/etc$" "$TMP/caseB.out" \
   && grep -q "^YX_NET_PREFIX=yx-staging$" "$TMP/caseB.out" \
   && grep -q "^YX_INSTANCE_OWNER=yx-staging$" "$TMP/caseB.out"; then
  ok "dotenv 异形（export/空格/引号）注入被识别并规范化纠正"
else
  bad "dotenv 异形规范化" "$(cat "$TMP/caseB.out" | head -6 | tr '\n' '|')"
fi

# ── 用例 C：语法畸形行 → 拒绝启动（重复键的纠正语义在用例 B 覆盖）──
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  printf 'this is not an assignment line\n' >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 && echo "GARBAGE_ACCEPTED" || echo "GARBAGE_REFUSED"
) > "$TMP/caseC.out" 2>&1 || true
if grep -q "GARBAGE_REFUSED" "$TMP/caseC.out" && ! grep -q "GARBAGE_ACCEPTED" "$TMP/caseC.out"; then
  ok "语法畸形行拒绝启动"
else
  bad "畸形行拒绝" "$(cat "$TMP/caseC.out" | grep -E 'GARBAGE' | tr '\n' ' ')"
fi

# ── 用例 D：shell 导出非 YX_ 变量（LITELLM_MASTER_KEY / COMPOSE_PROFILES）──
# 恢复干净基线
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  rm -f .env.staging .env.staging.secrets
  bash staging-up.sh --init >/dev/null 2>&1 || true
)
# D1: env -i 守卫下的渲染
D_OUT=$(cd "$TMP/repo/deploy/cloud" && bash -c '
  export LITELLM_MASTER_KEY=sk-shell-injected
  export COMPOSE_PROFILES=a5-pilot
  export YX_NET_PREFIX=yx-evil
  . ./staging-env-guard.sh
  compose_isolated config --no-env-resolution --format json 2>/dev/null
' 2>/dev/null) || true
D_CHECK=$(echo "$D_OUT" | python3 -c "
import sys, json
try:
    cfg = json.load(sys.stdin)
except Exception:
    print('RENDER_UNPARSEABLE'); sys.exit()
svcs = cfg.get('services', {})
lm = (svcs.get('litellm', {}).get('environment', {}) or {}).get('LITELLM_MASTER_KEY', '?')
nets = sorted((v.get('name') or k) for k, v in cfg.get('networks', {}).items())
has_a5 = any('a5' in s for s in svcs)
evil = any('evil' in n for n in nets)
print(f'master={lm[:24]}|a5={has_a5}|evil={evil}|nets={len(nets)}')
" 2>/dev/null) || D_CHECK="RENDER_UNPARSEABLE"
# D2: 对照组——裸 compose 同一导出必须穿透（证明攻击面真实）
D_CTRL=$(cd "$TMP/repo/deploy/cloud" && bash -c '
  export LITELLM_MASTER_KEY=sk-shell-injected
  docker compose -p yx-staging -f docker-compose.yml --env-file .env.staging --env-file release-manifest.staging.env config --no-env-resolution --format json 2>/dev/null
' 2>/dev/null | python3 -c "
import sys, json
try:
    cfg = json.load(sys.stdin)
    lm = (cfg.get('services', {}).get('litellm', {}).get('environment', {}) or {}).get('LITELLM_MASTER_KEY', '?')
    print('ctrl-master=' + lm[:24])
except Exception:
    print('ctrl-unparseable')
" 2>/dev/null) || D_CTRL="ctrl-unparseable"
echo "  D 探针: guard[$D_CHECK] ctrl[$D_CTRL]"
if echo "$D_CHECK" | grep -q "a5=False" && echo "$D_CHECK" | grep -q "evil=False" \
   && ! echo "$D_CHECK" | grep -q "master=sk-shell-injected" \
   && echo "$D_CTRL" | grep -q "ctrl-master=sk-shell-injected"; then
  ok "shell 导出非 YX_ 变量（LITELLM_MASTER_KEY/COMPOSE_PROFILES）被 env -i 屏蔽（对照组穿透实证）"
else
  bad "shell 非 YX_ 导出屏蔽" "guard=[$D_CHECK] ctrl=[$D_CTRL]"
fi

# ── 用例 E：HOST_ROOT 含 .. 逃逸段 → 拒绝 ──
mkdir -p "$TMP/yx-staging"
(
  cd "$TMP/repo/deploy/cloud"
  if YX_STAGING_HOST_ROOT="$TMP/yx-staging/../prod-sentinel" bash staging-up.sh --init >/dev/null 2>&1; then
    echo "TRAVERSAL_ACCEPTED"
  else
    echo "TRAVERSAL_REFUSED"
  fi
) > "$TMP/caseE.out" 2>&1 || true
if grep -q "TRAVERSAL_REFUSED" "$TMP/caseE.out" && ! grep -q "TRAVERSAL_ACCEPTED" "$TMP/caseE.out" \
   && [ ! -e "$TMP/prod-sentinel" ]; then
  ok "HOST_ROOT 含 .. 逃逸段被拒（根外哨兵目录未创建）"
else
  bad "HOST_ROOT traversal 拒绝" "$(cat "$TMP/caseE.out" | tail -2 | tr '\n' ' ') sentinel-exists=$([ -e "$TMP/prod-sentinel" ] && echo yes || echo no)"
fi

# ── 用例 F：HOST_ROOT 完全不含 yx-staging → 拒绝（原有断言保留）──
(
  cd "$TMP/repo/deploy/cloud"
  if YX_STAGING_HOST_ROOT=/etc bash staging-up.sh --init >/dev/null 2>&1; then echo "ETC_ACCEPTED"; else echo "ETC_REFUSED"; fi
) | grep -q ETC_REFUSED \
  && ok "HOST_ROOT=/etc 被拒（fail-closed）" \
  || bad "HOST_ROOT 校验" "/etc 未被拒绝"

# ── 用例 G：宿主树 mock 重写 ──
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  rm -f "$VALID_ROOT/etc/provider-upstream.env"
  echo 'MINIMAX_API_KEY=real-prod-key-injected' > "$VALID_ROOT/etc/provider-upstream.env"
  bash staging-up.sh --init >/dev/null 2>&1 || echo "INIT_FAILED_G"
  grep -c 'mock-upstream' "$VALID_ROOT/etc/provider-upstream.env" 2>/dev/null || true
  grep -c 'real-prod-key-injected' "$VALID_ROOT/etc/provider-upstream.env" 2>/dev/null || echo "leak-count-0"
) > "$TMP/caseG.out" 2>&1 || true
G_MOCK=$(grep -oE '^[0-9]+$' "$TMP/caseG.out" | head -1)
if [ "${G_MOCK:-0}" -ge 4 ] && grep -q "leak-count-0" "$TMP/caseG.out"; then
  ok "宿主树 provider-upstream.env 每次 up 强制重写为 mock（注入真值被清掉）"
else
  bad "宿主树 mock 重写" "$(cat "$TMP/caseG.out" | tail -3 | tr '\n' ' ')"
fi

# ── 用例 H：归类表覆盖完整性（compose 新增变量未归类即失败）──
if python3 staging-env-write.py --check-coverage docker-compose.yml docker-compose.handbook.yml >/dev/null 2>&1; then
  ok "compose 全部插值变量均已归类（staging-env-write.py TABLE 覆盖完整）"
else
  bad "归类覆盖" "compose 存在未归类的插值变量——python3 staging-env-write.py --check-coverage"
fi

# ── 用例 I：「引号值+行尾注释」四种形态（三审 P2-1）──
# 评审实证 KEY="1024" # comment 被旧版损坏为 KEY=""1024" # comment"，
# compose 渲染 rc=1 且重跑 init 不可自愈。四种形态：双引号+注释、单引号+注释、
# 简单引号无注释、# 在引号内（字面量不是注释）。
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  rm -f .env.staging .env.staging.secrets
  bash staging-up.sh --init >/dev/null 2>&1 || true
  {
    echo 'YX_INSTANCE_MEMORY_MB="1024" # prod inline comment'
    echo "YX_INSTANCE_CPUS = '2.0' # comment"
    echo 'YX_INSTANCE_PIDS_LIMIT="512"'
    echo 'YX_DECK_LLM_MODEL="model # not a comment"'
  } >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 && echo "INIT_RC0" || echo "INIT_FAILED"
  # 写回值必须是 canonical 且解析回原值
  python3 - <<'PYEOF'
import importlib.util, io, sys
spec = importlib.util.spec_from_file_location("sew", "staging-env-write.py")
sew = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sew)
out, dups, rep = sew.read_env_file(".env.staging", dup_policy="last-wins")
print("MEM", repr(out.get("YX_INSTANCE_MEMORY_MB")))
print("CPUS", repr(out.get("YX_INSTANCE_CPUS")))
print("PIDS", repr(out.get("YX_INSTANCE_PIDS_LIMIT")))
print("MODEL", repr(out.get("YX_DECK_LLM_MODEL")))
# 坏值形态不得存在
raw = open(".env.staging").read()
print("DOUBLEQUOTED", '""1024"' in raw or "''1024'" in raw)
PYEOF
  # compose 渲染必须成功
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json >/dev/null 2>&1) && echo "RENDER_RC0" || echo "RENDER_FAILED"
) > "$TMP/caseI.out" 2>&1 || true
if grep -q "INIT_RC0" "$TMP/caseI.out" \
   && grep -q "MEM '1024'" "$TMP/caseI.out" \
   && grep -q "CPUS '2.0'" "$TMP/caseI.out" \
   && grep -q "PIDS '512'" "$TMP/caseI.out" \
   && grep -q "MODEL 'model # not a comment'" "$TMP/caseI.out" \
   && grep -q "DOUBLEQUOTED False" "$TMP/caseI.out" \
   && grep -q "RENDER_RC0" "$TMP/caseI.out"; then
  ok "引号值+行尾注释四形态：解析正确、canonical 写回、compose 渲染 rc0"
else
  bad "引号+注释形态" "$(cat "$TMP/caseI.out" | grep -E 'MEM|CPUS|PIDS|MODEL|DOUBLE|RENDER|INIT' | tr '\n' ' ')"
fi

# ── 用例 J：受损生成物自愈（三审 P2-1 自愈要求）──
# 手工注入旧版改写器产生的坏值形态，重跑 init 必须识别修复（或拒绝），
# 不得把坏值当稳定 raw 继续写。
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  # 注入旧版损坏形态（手工模拟，与评审实测一致）
  echo 'YX_INSTANCE_MEMORY_MB=""1024" # prod inline comment"' >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 && echo "INIT_RC0" || echo "INIT_FAILED"
  python3 - <<'PYEOF'
import importlib.util
spec = importlib.util.spec_from_file_location("sew", "staging-env-write.py")
sew = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sew)
out, dups, rep = sew.read_env_file(".env.staging", dup_policy="last-wins")
print("MEM", repr(out.get("YX_INSTANCE_MEMORY_MB")))
raw = open(".env.staging").read()
print("CORRUPT_RESIDUE", '""1024"' in raw)
PYEOF
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json >/dev/null 2>&1) && echo "RENDER_RC0" || echo "RENDER_FAILED"
) > "$TMP/caseJ.out" 2>&1 || true
if grep -q "INIT_RC0" "$TMP/caseJ.out" \
   && grep -q "MEM '1024'" "$TMP/caseJ.out" \
   && grep -q "CORRUPT_RESIDUE False" "$TMP/caseJ.out" \
   && grep -q "RENDER_RC0" "$TMP/caseJ.out"; then
  ok "受损生成物（双层引号坏值）重跑 init 自愈：值复原、坏形态清除、渲染 rc0"
else
  bad "受损生成物自愈" "$(cat "$TMP/caseJ.out" | grep -E 'MEM|CORRUPT|RENDER|INIT' | tr '\n' ' ')"
fi

# ── 用例 K：release-manifest.staging.env 注入 → guard 拒绝渲染（三审 P2-2）──
# 评审实测：仅向 manifest 追加键即可让渲染多出 A5 服务、激活 A5、替换 master。
# 修复后 compose_isolated 每次调用前 fail-closed 校验键白名单。
(
  cd "$TMP/repo/deploy/cloud"
  cp release-manifest.staging.env "$TMP/manifest.bak"
  cat >> release-manifest.staging.env <<'INJECT'
COMPOSE_PROFILES=a5-pilot
YX_A5_PILOT_ON=1
LITELLM_MASTER_KEY=sk-manifest-canary
YX_NET_PREFIX=yx-manifest-evil
YX_INSTANCE_OWNER=yx-cloud
YX_A5_BROWSER_PROOF_KEY=manifest-canary-proof
YX_A5_DISPATCH_SECRET=manifest-canary-dispatch
YX_A5_PILOT_USER_ID=manifest-user
YX_A5_PILOT_TENANT_ID=manifest-tenant
YX_A5_PILOT_INSTANCE_ID=manifest-inst
YX_A5_SPAWNER_IMAGE=yx-spawner:test
YX_A5_GATEWAY_IMAGE=yx-gateway-front:test
YX_A5_STUDY_BACKEND_IMAGE=yx-study-backend:test
YX_A5_RENDERER_IMAGE=yx-a5-renderer:test
YX_A5_INSTANCE_IMAGE_ID=yx-harness:test
YX_A5_HOST_VIRTUAL_KEY_DIR=./a5-vkey-placeholder
INJECT
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json >/dev/null 2>&1) \
    && echo "INJECTION_RENDERED" || echo "INJECTION_REFUSED"
  # 对照组：裸 compose 同一 manifest 必须渲染穿透（证明攻击面真实）
  docker compose -p yx-staging -f docker-compose.yml --env-file .env.staging --env-file release-manifest.staging.env \
    config --no-env-resolution --format json 2>/dev/null | python3 -c "
import sys, json
try:
    cfg = json.load(sys.stdin)
    svcs = cfg.get('services', {})
    lm = (svcs.get('litellm', {}).get('environment', {}) or {}).get('LITELLM_MASTER_KEY', '?')
    print(f'ctrl-count={len(svcs)} ctrl-master={lm[:24]} ctrl-a5={any(chr(97)+\"5\" in s for s in svcs)}')
except Exception:
    print('ctrl-unparseable')
" 2>/dev/null || echo "ctrl-unparseable"
  # 恢复白名单 manifest 后 guard 渲染必须恢复 rc0（校验不误伤合法清单）
  cp "$TMP/manifest.bak" release-manifest.staging.env
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json >/dev/null 2>&1) \
    && echo "CLEAN_RENDER_RC0" || echo "CLEAN_RENDER_FAILED"
) > "$TMP/caseK.out" 2>&1 || true
if grep -q "INJECTION_REFUSED" "$TMP/caseK.out" && ! grep -q "INJECTION_RENDERED" "$TMP/caseK.out" \
   && grep -qE "ctrl-count=18" "$TMP/caseK.out" \
   && grep -q "ctrl-master=sk-manifest-canary" "$TMP/caseK.out" \
   && grep -q "CLEAN_RENDER_RC0" "$TMP/caseK.out"; then
  ok "release-manifest 注入（A5/master/owner）被白名单校验拒绝（对照组穿透实证，合法清单不误伤）"
else
  bad "manifest 白名单校验" "$(cat "$TMP/caseK.out" | tr '\n' ' ' | head -c 300)"
fi

# ── 用例 L：未归类新变量运行时 fail-closed（三审 P3-2）──
# compose 新增插值变量未归类时 init 必须失败（不再只警告 rc0）。
# 覆盖检查扫 compose 原文的 ${VAR} 形态，注释行里的引用同样计入（宽松侧，
# 宁多勿漏）——探针直接在文件尾追加一行注释形态的未归类变量即可。
(
  cd "$TMP/repo/deploy/cloud"
  cp docker-compose.yml "$TMP/compose.bak"
  python3 staging-env-write.py --check-coverage docker-compose.yml >/dev/null 2>&1 && echo "BASE_COVERAGE_OK" || echo "BASE_COVERAGE_FAIL"
  cp docker-compose.yml "$TMP/compose-probe.yml"
  printf '\n# probe: ${YX_UNCLASSIFIED_PROBE:-x}\n' >> "$TMP/compose-probe.yml"
  python3 staging-env-write.py --check-coverage "$TMP/compose-probe.yml" >/dev/null 2>&1 && echo "PROBE_PASSED" || echo "PROBE_REFUSED"
  # init_env 运行时门：把注入版换进 deploy 目录，staging-up --init 必须失败
  cp "$TMP/compose-probe.yml" docker-compose.yml
  (export YX_STAGING_HOST_ROOT="$VALID_ROOT"; bash staging-up.sh --init >/dev/null 2>&1) && echo "INIT_ACCEPTED" || echo "INIT_REFUSED"
  cp "$TMP/compose.bak" docker-compose.yml
) > "$TMP/caseL.out" 2>&1 || true
if grep -q "BASE_COVERAGE_OK" "$TMP/caseL.out" \
   && grep -q "PROBE_REFUSED" "$TMP/caseL.out" \
   && grep -q "INIT_REFUSED" "$TMP/caseL.out" && ! grep -q "INIT_ACCEPTED" "$TMP/caseL.out"; then
  ok "未归类新变量运行时 fail-closed（coverage 检查拦下 staging-up --init）"
else
  bad "运行时 coverage 门" "$(cat "$TMP/caseL.out" | tr '\n' ' ' | head -c 200)"
fi

# ── 用例 M：旧 writer 损坏旋钮形态自愈/拒绝（四审 P2-1 残留）──
# 评审四个探针形态：双引号、单引号、模型键（字符串型）、双键混合。
# 外加：数字旋钮纯垃圾拒绝、合法含特殊字符值不误伤（反向验证）。
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  rm -f .env.staging .env.staging.secrets
  bash staging-up.sh --init >/dev/null 2>&1 || true
  # M1: 评审探针——单引号损坏 + 模型键损坏 + 双键混合（双引号损坏）
  {
    echo 'YX_INSTANCE_CPUS="'"'"'2.0'"'"' # another comment"'
    echo 'YX_DECK_LLM_MODEL="'"'"'model-x'"'"' # prod comment"'
    echo 'YX_INSTANCE_MEMORY_MB=""1024" # prod inline comment"'
  } >> .env.staging
  bash staging-up.sh --init 2>/dev/null | grep -c "自愈修复" || true
  python3 - <<'PYEOF'
import importlib.util
spec = importlib.util.spec_from_file_location("sew", "staging-env-write.py")
sew = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sew)
out, _, _ = sew.read_env_file(".env.staging", dup_policy="last-wins")
print("CPUS", repr(out.get("YX_INSTANCE_CPUS")))
print("MODEL", repr(out.get("YX_DECK_LLM_MODEL")))
print("MEM", repr(out.get("YX_INSTANCE_MEMORY_MB")))
raw = open(".env.staging").read()
print("RESIDUE", "# another comment" in raw or "# prod comment" in raw)
PYEOF
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json >/dev/null 2>&1) && echo "RENDER_RC0" || echo "RENDER_FAILED"
) > "$TMP/caseM1.out" 2>&1 || true
if grep -q "CPUS '2.0'" "$TMP/caseM1.out"    && grep -q "MODEL 'model-x'" "$TMP/caseM1.out"    && grep -q "MEM '1024'" "$TMP/caseM1.out"    && grep -q "RESIDUE False" "$TMP/caseM1.out"    && grep -q "RENDER_RC0" "$TMP/caseM1.out"; then
  ok "旧损坏旋钮四探针（单引号/模型键/双键混合）全部自愈：真值复原、注释残留清零、渲染 rc0"
else
  bad "损坏旋钮自愈" "$(cat "$TMP/caseM1.out" | grep -E 'CPUS|MODEL|MEM|RESIDUE|RENDER' | tr '
' ' ')"
fi

# M2: 误伤反向验证——合法含特殊字符值不得被判腐败
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  rm -f .env.staging .env.staging.secrets
  bash staging-up.sh --init >/dev/null 2>&1 || true
  {
    echo 'YX_DECK_LLM_MODEL="model # not a comment"'
    echo 'YX_INSTANCE_CPUS=2.0'
    echo 'YX_INSTANCE_MEMORY_MB=1024'
  } >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 && echo "INIT_RC0" || echo "INIT_FAILED"
  python3 - <<'PYEOF'
import importlib.util
spec = importlib.util.spec_from_file_location("sew", "staging-env-write.py")
sew = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sew)
out, _, _ = sew.read_env_file(".env.staging", dup_policy="last-wins")
print("MODEL", repr(out.get("YX_DECK_LLM_MODEL")))
print("CPUS", repr(out.get("YX_INSTANCE_CPUS")))
PYEOF
) > "$TMP/caseM2.out" 2>&1 || true
if grep -q "INIT_RC0" "$TMP/caseM2.out"    && grep -q "MODEL 'model # not a comment'" "$TMP/caseM2.out"    && grep -q "CPUS '2.0'" "$TMP/caseM2.out"; then
  ok "误伤反向验证：合法含 # 模型名/数字旋钮不被判腐败，值原样保留"
else
  bad "误伤反向验证" "$(cat "$TMP/caseM2.out" | grep -E 'MODEL|CPUS|INIT' | tr '
' ' ')"
fi

# M3: 数字旋钮纯垃圾值拒绝（非数字内容本身就是损坏判定依据）
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  printf 'YX_INSTANCE_CPUS=abc-not-a-number
' >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 && echo "GARBAGE_ACCEPTED" || echo "GARBAGE_REFUSED"
  # 清理探针行恢复干净态
  rm -f .env.staging .env.staging.secrets
  bash staging-up.sh --init >/dev/null 2>&1 || true
) > "$TMP/caseM3.out" 2>&1 || true
if grep -q "GARBAGE_REFUSED" "$TMP/caseM3.out" && ! grep -q "GARBAGE_ACCEPTED" "$TMP/caseM3.out"; then
  ok "数字旋钮非数字内容拒绝启动（损坏判定依据）"
else
  bad "数字旋钮拒绝" "$(cat "$TMP/caseM3.out" | grep GARBAGE | tr '
' ' ')"
fi

# ── 用例 N：keydir 值锁 + 独立清单派生（四审 P2-2 残留）──
# N1: manifest 里 keydir 改绝对路径（模拟生产激活态）→ guard 拒绝
(
  cd "$TMP/repo/deploy/cloud"
  cp release-manifest.staging.env "$TMP/manifest.bak-n"
  sed -i '' 's|^YX_A5_KEYDIR_BIND_SOURCE=.*|YX_A5_KEYDIR_BIND_SOURCE=/tmp/prod-keys-secret|' release-manifest.staging.env 2>/dev/null     || sed -i 's|^YX_A5_KEYDIR_BIND_SOURCE=.*|YX_A5_KEYDIR_BIND_SOURCE=/tmp/prod-keys-secret|' release-manifest.staging.env
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution >/dev/null 2>&1)     && echo "KEYDIR_ACCEPTED" || echo "KEYDIR_REFUSED"
  cp "$TMP/manifest.bak-n" release-manifest.staging.env
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution >/dev/null 2>&1)     && echo "CLEAN_RC0" || echo "CLEAN_FAILED"
) > "$TMP/caseN1.out" 2>&1 || true
if grep -q "KEYDIR_REFUSED" "$TMP/caseN1.out" && ! grep -q "KEYDIR_ACCEPTED" "$TMP/caseN1.out"    && grep -q "CLEAN_RC0" "$TMP/caseN1.out"; then
  ok "keydir 绝对路径（生产激活态形态）被值锁拒绝，合法占位不误伤"
else
  bad "keydir 值锁" "$(cat "$TMP/caseN1.out" | tr '
' ' ' | head -c 200)"
fi

# N2: 生产共享清单派生——共享清单含激活态 keydir，预发派生后必须是占位，
# 且预发绝不直接消费共享清单（镜像行继承验证）
(
  cd "$TMP/repo/deploy/cloud"
  # 造生产形态共享清单（含激活态绝对路径——write-release-manifest.sh 的合法产出）
  cat > release-manifest.env <<'PRODMANI'
YX_LITELLM_IMAGE=yx-litellm:prod-tag
YX_SPAWNER_IMAGE=yx-spawner:prod-tag
YX_RADAR_IMAGE=yx-radar:prod-tag
YX_GATEWAY_FRONT_IMAGE=yx-gateway-front:prod-tag
YX_WEB_PROXY_IMAGE=yx-web-proxy:prod-tag
YX_BROWSER_IMAGE=yx-browser:prod-tag
YX_STUDY_BACKEND_IMAGE=yx-study-backend:prod-tag
YX_STUDY_PRESS_IMAGE=yx-study-press:prod-tag
YX_PHOTO_DECK_IMAGE=yx-photo-deck:prod-tag
YX_DOCKER_PROXY_IMAGE=yx-docker-api-proxy:prod-tag
YX_A5_KEYDIR_BIND_SOURCE=/run/prod-a5-keys-active
PRODMANI
  rm -f release-manifest.staging.env
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  bash staging-up.sh --init >/dev/null 2>&1 && echo "INIT_RC0" || echo "INIT_FAILED"
  echo "--- 派生出的预发清单 ---"
  grep -E "^YX_SPAWNER_IMAGE=|^YX_A5_KEYDIR_BIND_SOURCE=" release-manifest.staging.env 2>/dev/null || echo "STAGING_MANIFEST_MISSING"
  # 预发渲染必须用占位 keydir，且不出现生产路径
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json 2>/dev/null) | python3 -c "
import sys, json
try:
    cfg = json.load(sys.stdin)
    vols = cfg['services'].get('study-backend', {}).get('volumes', [])
    srcs = [str(v.get('source', '')) for v in vols if isinstance(v, dict)]
    print('KEYDIR_MOUNT_PROD', any('prod-a5-keys' in s for s in srcs))
    print('SPAWNER_IMG', cfg['services'].get('spawner', {}).get('image', '?'))
except Exception as e:
    print('RENDER_ERR', e)
"
  rm -f release-manifest.env
) > "$TMP/caseN2.out" 2>&1 || true
cat "$TMP/caseN2.out" | grep -vE "^ Container|^$" | head -6
if grep -q "INIT_RC0" "$TMP/caseN2.out"    && grep -q "^YX_A5_KEYDIR_BIND_SOURCE=./a5-vkey-placeholder$" <(grep "BIND_SOURCE" "$TMP/caseN2.out" 2>/dev/null || echo) 2>/dev/null    || grep -q "YX_A5_KEYDIR_BIND_SOURCE=./a5-vkey-placeholder" "$TMP/caseN2.out"; then
  if grep -q "KEYDIR_MOUNT_PROD False" "$TMP/caseN2.out"      && grep -q "SPAWNER_IMG yx-spawner:prod-tag" "$TMP/caseN2.out"; then
    ok "独立清单派生：生产激活态 keydir 不进预发（挂载无生产路径），镜像行继承生产标签"
  else
    bad "派生渲染验证" "$(cat "$TMP/caseN2.out" | grep -E 'KEYDIR_MOUNT|SPAWNER_IMG' | tr '
' ' ')"
  fi
else
  bad "独立清单派生" "$(cat "$TMP/caseN2.out" | tr '
' ' ' | head -c 250)"
fi

# ── 用例 O：研学后端 PG 切换排练（2026-12-22 工作包 2-1）──
# staging 必须能安全排练 PG 切换，否则 staging-up 会直接拒绝新变量/或排练
# 落在半激活态。覆盖：默认关闭形态、旋钮开启后的 profile 自动接线、
# 密码 pin 分类（生产 canary 复制被纠正）、开关语义合同（0=开）。
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  rm -f .env.staging .env.staging.secrets
  bash staging-up.sh --init >/dev/null 2>&1 || echo "INIT_FAILED_O1"
  # O1: 默认（无旋钮）——COMPOSE_PROFILES 空、study-pg 不在渲染里、DATABASE_URL 空串
  python3 - <<'PYEOF'
import importlib.util
spec = importlib.util.spec_from_file_location("sew", "staging-env-write.py")
sew = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sew)
out, _, _ = sew.read_env_file(".env.staging", dup_policy="last-wins")
print("O1_PROFILES", repr(out.get("COMPOSE_PROFILES")))
print("O1_PG_ON", repr(out.get("YX_STUDY_PG_ON")))
print("O1_PG_PW_SET", bool(out.get("YX_STUDY_PG_PASSWORD")))
PYEOF
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json 2>/dev/null) | python3 -c "
import sys, json
cfg = json.load(sys.stdin)
svcs = cfg.get('services', {})
print('O1_HAS_STUDYPG', 'study-pg' in svcs)
print('O1_DBURL', repr((svcs.get('study-backend', {}).get('environment', {}) or {}).get('DATABASE_URL')))
"
  # O2: 用户开旋钮（写 1）→ init 后 COMPOSE_PROFILES 自动带 study-pg，
  # 渲染出 study-pg（只接 study-net）、后端拿到含 pin 密码的连接串
  echo 'YX_STUDY_PG_ON=1' >> .env.staging
  bash staging-up.sh --init >/dev/null 2>&1 || echo "INIT_FAILED_O2"
  python3 - <<'PYEOF'
import importlib.util
spec = importlib.util.spec_from_file_location("sew", "staging-env-write.py")
sew = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sew)
out, _, _ = sew.read_env_file(".env.staging", dup_policy="last-wins")
print("O2_PROFILES", repr(out.get("COMPOSE_PROFILES")))
print("O2_PG_ON", repr(out.get("YX_STUDY_PG_ON")))
PYEOF
  (. ./staging-env-guard.sh && compose_isolated config --no-env-resolution --format json 2>/dev/null) | python3 -c "
import sys, json
cfg = json.load(sys.stdin)
svcs = cfg.get('services', {})
pg = svcs.get('study-pg')
print('O2_HAS_STUDYPG', pg is not None)
if pg:
    print('O2_PG_NETS', sorted((pg.get('networks') or {}).keys()))
    print('O2_PG_PORTS', bool(pg.get('ports')))
env = (svcs.get('study-backend', {}).get('environment', {}) or {})
dburl = (env.get('DATABASE_URL') or '').replace('%40', '@')
print('O2_DBURL_PREFIX', dburl.startswith('postgresql://study:'))
print('O2_DBURL_HOST', '@study-pg:5432/study' in dburl)
nets = sorted((v.get('name') or k) for k, v in cfg.get('networks', {}).items())
print('O2_STUDY_NET', 'yx-staging-study-net' in nets)
print('O2_PROD_NET_LEAK', 'yx-study-net' in nets)
"
  # O3: pin 分类——注入生产形态 canary 密码后 init 必须纠正回 secrets 的独立 pin 值
  CANARY_PW=prod-canary-study-pg-password
  python3 - "$CANARY_PW" <<'PYEOF'
import sys
canary = sys.argv[1]
lines = open('.env.staging').read().splitlines()
lines = [l if not l.startswith('YX_STUDY_PG_PASSWORD=') else f'YX_STUDY_PG_PASSWORD={canary}' for l in lines]
open('.env.staging', 'w').write('\n'.join(lines) + '\n')
PYEOF
  bash staging-up.sh --init >/dev/null 2>&1 || echo "INIT_FAILED_O3"
  grep -q "^YX_STUDY_PG_PASSWORD=${CANARY_PW}$" .env.staging && echo "O3_CANARY_SURVIVED" || echo "O3_CANARY_CORRECTED"
  PW_LINE=$(grep "^YX_STUDY_PG_PASSWORD=" .env.staging | head -1)
  grep -qF "$PW_LINE" .env.staging.secrets && echo "O3_MATCHES_SECRETS" || echo "O3_SECRETS_MISMATCH"
  # O4: 开关语义合同——0 也是「开」（旋钮原样保留 + profile 仍带 study-pg）
  python3 - <<'PYEOF'
lines = open('.env.staging').read().splitlines()
lines = [l if not l.startswith('YX_STUDY_PG_ON=') else 'YX_STUDY_PG_ON=0' for l in lines]
open('.env.staging', 'w').write('\n'.join(lines) + '\n')
PYEOF
  bash staging-up.sh --init >/dev/null 2>&1 || echo "INIT_FAILED_O4"
  python3 - <<'PYEOF'
import importlib.util
spec = importlib.util.spec_from_file_location("sew", "staging-env-write.py")
sew = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sew)
out, _, _ = sew.read_env_file(".env.staging", dup_policy="last-wins")
print("O4_PG_ON", repr(out.get("YX_STUDY_PG_ON")))
print("O4_PROFILES", repr(out.get("COMPOSE_PROFILES")))
PYEOF
) > "$TMP/caseO.out" 2>&1 || true
if grep -q "O1_PROFILES ''" "$TMP/caseO.out" \
   && grep -q "O1_PG_PW_SET True" "$TMP/caseO.out" \
   && grep -q "O1_HAS_STUDYPG False" "$TMP/caseO.out" \
   && grep -q "O1_DBURL ''" "$TMP/caseO.out" \
   && grep -q "O2_PROFILES 'study-pg'" "$TMP/caseO.out" \
   && grep -q "O2_HAS_STUDYPG True" "$TMP/caseO.out" \
   && grep -q "O2_PG_NETS \['study-net'\]" "$TMP/caseO.out" \
   && grep -q "O2_PG_PORTS False" "$TMP/caseO.out" \
   && grep -q "O2_DBURL_PREFIX True" "$TMP/caseO.out" \
   && grep -q "O2_DBURL_HOST True" "$TMP/caseO.out" \
   && grep -q "O2_STUDY_NET True" "$TMP/caseO.out" \
   && grep -q "O2_PROD_NET_LEAK False" "$TMP/caseO.out" \
   && grep -q "O3_CANARY_CORRECTED" "$TMP/caseO.out" \
   && grep -q "O3_MATCHES_SECRETS" "$TMP/caseO.out" \
   && grep -q "O4_PG_ON '0'" "$TMP/caseO.out" \
   && grep -q "O4_PROFILES 'study-pg'" "$TMP/caseO.out"; then
  ok "PG 切换排练：默认关闭零接线/旋钮开自动带 profile/密码 pin 独立纠正生产 canary/开关 0=开"
else
  bad "PG 切换排练" "$(cat "$TMP/caseO.out" | grep -E '^O[0-9]' | tr '\n' ' ')"
fi
# 清理 O 探针，恢复默认态（后续若有用例不受影响）
(
  cd "$TMP/repo/deploy/cloud"
  export YX_STAGING_HOST_ROOT="$VALID_ROOT"
  rm -f .env.staging .env.staging.secrets
  bash staging-up.sh --init >/dev/null 2>&1 || true
)

echo
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ] && echo "GUARD SELFTEST PASS" || { echo "GUARD SELFTEST FAIL"; exit 1; }
