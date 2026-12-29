#!/usr/bin/env bash
# release-selftest.sh —— release.sh 的离线自测（工作包 1-2 验收证据）。
#
#   bash deploy/cloud/release-selftest.sh
#
# 不连生产、不构建镜像、不产生任何费用。在临时目录里造一个 mock 仓库副本
#（真实 git 仓库 + 本地裸仓库当 origin），用 release.sh 的真实代码跑完整
# 发布流程；外部依赖（deploy.sh / backup.sh / smoke.sh / docker）用桩替代——
# 被测的是 release.sh 的编排逻辑：前置检查顺序、锁的互斥与崩溃恢复、备份
# 门禁语义、发布日志。
#
# 覆盖场景：
#   1. happy path：完整发布成功，日志恰好一条含提交号/镜像标签/操作人/结果；
#   2. 并发互斥（验收标准）：两个发布同时执行，后一个被明确拒绝（退出码 3）；
#   3. 锁日志零密钥：锁文件与发布日志都不含 .env 里的密钥值；
#   4. deploy 失败：结果 failed、备注含原因、锁释放、日志如实记录；
#   5. 冒烟失败：部署成功但冒烟 FAIL → 整体 failed；
#   6. 备份失败（exit 1）→ 发布中止，deploy 根本不执行；
#   7. 备份 exit 3（未配置异地）→ 警告放行，日志如实记 ok-no-offsite；
#   8. 崩溃恢复：kill -9 主进程后部署子进程继续持锁 + in_progress 墓碑留下；
#   9. 锁文件陈旧内容不影响持锁判定（flock 语义在 fd 不在文件内容）；
#  10. 双人闸门口径竞抢：两个发布同一时刻放行，恰好一个成功一个被拒；
#  11. 前置门禁：脏工作树（非豁免文件）时发布在前置检查被拒，不写日志；
#  12. 操作人注入：YX_OPERATOR 含「 | 结果 success」不会伪造日志字段；
#  13. 审计门槛：操作人解析为 root 时拒绝发布（退出码 2）；
#  14. 相对路径调用：bash deploy/cloud/release.sh（cwd=仓库根）正常完成；
#  15. SIGTERM 记 aborted：可捕获信号进 EXIT trap，墓碑原位改写为终态；
#  16. 备份产物核验：rc 0 但无 manifest 产物时按备份失败中止；
#  17. A5 校验前置：YX_A5_PILOT_ON=0（非法真值）在前置被拒；
#  18. smoke.sh 费用静态约束：images/generations 只存在于 --llm-chain 门内；
#  21. 手工必填键缺失（staging 排练发现 #7）：前置点名缺项 + 可操作提示，零副作用中止；
#  22. 自动生成令牌缺失（发现 #7 正例）：临时占位补位渲染校验，.env 本体零改动；
#  23-25. runsc 运行环境检查端到端（发现 #10）：runsc 在场通过 / daemon 故障与
#     「无 runsc」分开报错（各为负控）。

set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "ok    $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL  $*" >&2; }

# ── 夹具：mock 仓库 ───────────────────────────────────────────────────────
# 谱系与 build-provenance-selftest 相同：base → bare origin → clone 工作副本，
# 真实提交真实推送——build-provenance 走的是真 git 逻辑，不是桩。
mkdir -p "$WORK/base"
git -C "$WORK/base" init -q -b main
git -C "$WORK/base" config user.email selftest@example.invalid
git -C "$WORK/base" config user.name selftest
mkdir -p "$WORK/base/deploy/cloud/seeds" "$WORK/base/deploy/cloud/ops" "$WORK/base/docs/ops"
cp "$HERE/release.sh" "$HERE/build-provenance.sh" "$HERE/write-release-manifest.sh" "$HERE/lib-runsc.sh" "$WORK/base/deploy/cloud/"
cp "$HERE/seeds/verify.sh" "$WORK/base/deploy/cloud/seeds/"

# 种子：一份自造的小文件 + 对应清单（真实 verify.sh + 真实 sha256 逻辑）
mkdir -p "$WORK/base/backend/study/seeds"
echo "selftest-seed-content" > "$WORK/base/backend/study/seeds/tiny.bin"
seed_hash="$(shasum -a 256 "$WORK/base/backend/study/seeds/tiny.bin" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/base/backend/study/seeds/tiny.bin" | cut -d' ' -f1)"
printf '%s  backend/study/seeds/tiny.bin\n' "$seed_hash" > "$WORK/base/deploy/cloud/seeds/manifest.txt"

# mock compose：单服务，校验镜像插值链能渲染（生产 compose 的变量覆盖校验
# 是 scripts/check-compose.mjs 的职责，不在此重复）。
# 引用两类手工/自动键（2026-12-22 发布脚本修复发现 #7 的自测接缝）：
#   SELFTEST_MANUAL_SECRET   手工必填键（deploy.sh 不自动生成）——缺失时前置
#                            必须明确失败（场景 21）；
#   AUTOGEN 令牌            deploy.sh 自动生成的令牌——.env 缺失时用临时占位
#                           补位渲染校验，不阻断发布（场景 22，列表驱动全覆盖）。
cat > "$WORK/base/deploy/cloud/docker-compose.yml" <<'EOF'
services:
  probe:
    image: ${YX_SPAWNER_IMAGE:?need manifest}
    environment:
      SELFTEST_MANUAL_SECRET: ${SELFTEST_MANUAL_SECRET:?set in .env}
      YX_PLATFORM_CONFIG_TOKEN: ${YX_PLATFORM_CONFIG_TOKEN:?set in .env}
      YX_BROWSER_TOKEN: ${YX_BROWSER_TOKEN:?set in .env}
      YX_BROWSER_PROXY_TOKEN: ${YX_BROWSER_PROXY_TOKEN:?set in .env}
      YX_BROWSER_PROOF_KEY: ${YX_BROWSER_PROOF_KEY:?set in .env}
      YX_RADAR_INTERNAL_TOKEN: ${YX_RADAR_INTERNAL_TOKEN:?set in .env}
EOF

# .gitignore：与真实仓库一致，.env 不进 git（服务器本地配置）——场景 21 需要
#「改动 .env 不弄脏工作树」才能走到前置扫描而不是被 build-provenance 先拦。
printf 'deploy/cloud/.env\n' > "$WORK/base/.gitignore"

# mock .env：含一个假密钥，用于验证密钥不泄露到锁文件与发布日志。
# SELFTEST_MANUAL_SECRET 在场（手工键满足基线）；YX_PLATFORM_CONFIG_TOKEN 故意
# 不写——全部 happy-path 场景都走「自动生成令牌缺失 → 临时占位渲染」路径。
# 与真实部署一致：.env 不进 git，在 clone 之后写入工作副本。
FAKE_SECRET="sk-selftest-deadbeefcafef00d"

mkdir -p "$WORK/base/deploy/cloud/a5-vkey-placeholder"
git -C "$WORK/base" add -A
git -C "$WORK/base" commit -qm "selftest base"
git clone -q --bare "$WORK/base" "$WORK/origin.git"
git clone -q "$WORK/origin.git" "$WORK/repo"
git -C "$WORK/repo" config user.email selftest@example.invalid
git -C "$WORK/repo" config user.name selftest
REPO="$WORK/repo"
# .env 是服务器本地生成物（与真实部署一致，.gitignore 豁免）——clone 后写入。
cat > "$REPO/deploy/cloud/.env" <<EOF
LITELLM_MASTER_KEY=$FAKE_SECRET
YX_SPAWNER_PG_PASSWORD=x
SELFTEST_MANUAL_SECRET=x
EOF
CLOUD="$REPO/deploy/cloud"
HEAD_SHA="$(git -C "$REPO" rev-parse HEAD)"
SHORT8="$(git -C "$REPO" rev-parse --short=8 HEAD)"

# ── 桩：deploy.sh / backup.sh / smoke.sh / docker ─────────────────────────
mkdir -p "$WORK/stubs"
cat > "$WORK/stubs/deploy.sh" <<'EOF'
#!/usr/bin/env bash
# deploy.sh 桩：只模拟耗时与成败，不构建不部署
# STUB_DEPLOY_GATE 指向控制文件时先等闸门出现打开（并发竞态同步用）
# STUB_DEPLOY_MARKER 指向路径时开工即 touch——「deploy 真的开始了」的判据
#（比「备份目录出现」精确：备份产物出现只说明 backup 阶段在跑，deploy 子进程
#  可能还没被 fork——评审二轮指出的场景 8 窄竞态）
[ -n "${STUB_DEPLOY_MARKER:-}" ] && touch "${STUB_DEPLOY_MARKER}"
if [ -n "${STUB_DEPLOY_GATE:-}" ]; then
  n=0; while [ ! -f "${STUB_DEPLOY_GATE}" ] && [ "$n" -lt 200 ]; do sleep 0.1; n=$((n+1)); done
fi
sleep "${STUB_DEPLOY_SLEEP:-0.5}" 2>/dev/null || sleep 1
echo "[deploy] stub deploy 完成（yx-* 标签由门禁决定）"
exit "${STUB_DEPLOY_RC:-0}"
EOF
cat > "$WORK/stubs/backup.sh" <<'EOF'
#!/usr/bin/env bash
# backup.sh 桩：pg_dump 关键字占位（release.sh 前置检查 grep 它）。
# 解析 --output-root/--prune-keep（release.sh 经 CLI 传入，优先级最高），
# 顺带断言这两个参数确实到场——CLI 传递中断时（比如又退回去走环境变量）
# 这个桩会让产物核验失败，场景断言立刻变红。
set -uo pipefail
out=""
saw_prune=0
while [ $# -gt 0 ]; do
  case "$1" in
    --output-root) out="$2"; shift 2 ;;
    --prune-keep) saw_prune=1; shift 2 ;;
    *) shift ;;
  esac
done
[ -n "$out" ] || { echo "stub: 缺 --output-root" >&2; exit 2; }
[ "$saw_prune" = 1 ] || { echo "stub: 缺 --prune-keep" >&2; exit 2; }
# STUB_BACKUP_NO_DIR=1：rc 自述成功但连输出根目录都没创建（评审三轮 P3 残留 A
# 的错位形态——此时 release.sh 的 ls 非零，没有 || true 兜底会被 errexit 杀成
# 通用 aborted 而不是如实的 invalid/failed）。
if [ "${STUB_BACKUP_NO_DIR:-}" = "1" ]; then
  echo "[yx-backup] 备份完成（stub，但什么都没写）"
  exit "${STUB_BACKUP_RC:-0}"
fi
ts="$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$out/$ts" || exit 1
# manifest 必须是可解析 JSON 对象且带必要字段——release.sh 核验内容不只是存在性。
# STUB_BACKUP_NO_MANIFEST=1 模拟「产物残缺」；STUB_BACKUP_BAD_MANIFEST=1 模拟
# 「文件在但内容损坏」；STUB_BACKUP_STR_MANIFEST / STUB_BACKUP_ARR_MANIFEST 模拟
# 「可解析但顶层不是对象」（评审三轮 P3 残留 B：子串/元素匹配曾蒙混过关）。
if [ "${STUB_BACKUP_NO_MANIFEST:-}" != "1" ]; then
  if [ "${STUB_BACKUP_BAD_MANIFEST:-}" = "1" ]; then
    echo 'this is not json at all' > "$out/$ts/manifest.json"
  elif [ "${STUB_BACKUP_STR_MANIFEST:-}" = "1" ]; then
    printf '"formatVersion overallStatus databases volumes"\n' > "$out/$ts/manifest.json"
  elif [ "${STUB_BACKUP_ARR_MANIFEST:-}" = "1" ]; then
    printf '["formatVersion","overallStatus","databases","volumes"]\n' > "$out/$ts/manifest.json"
  else
    printf '{"formatVersion":1,"overallStatus":"ok","databases":[],"volumes":[]}\n' > "$out/$ts/manifest.json"
  fi
  echo stub-sums > "$out/$ts/SHA256SUMS"
fi
echo "[yx-backup] 备份完成: ${out}/${ts}（stub）"
exit "${STUB_BACKUP_RC:-0}"
EOF
cat > "$WORK/stubs/smoke.sh" <<'EOF'
#!/usr/bin/env bash
# smoke 桩：回显参数供调用链断言，STUB_SMOKE_RC 控制成败
echo "SMOKE PASS (stub args: $*)"
exit "${STUB_SMOKE_RC:-0}"
EOF
chmod +x "$WORK/stubs/deploy.sh" "$WORK/stubs/backup.sh" "$WORK/stubs/smoke.sh"

# docker 桩：本机有 docker compose 就用真的（config 不需要 daemon）；
# 没有则用桩——release.sh 的前置渲染只调 `docker compose ... config`。
mkdir -p "$WORK/stubbin"
if docker compose version >/dev/null 2>&1; then
  DOCKER_MODE="real"
else
  cat > "$WORK/stubbin/docker" <<'EOF'
#!/usr/bin/env bash
# docker 桩：只放行 compose 子命令里的 config（渲染校验），其余拒绝
if [ "$1" = "compose" ]; then
  for a in "$@"; do
    if [ "$a" = "config" ] || [ "$a" = "-q" ]; then exit 0; fi
  done
  exit 0
fi
echo "stub docker: unsupported command $*" >&2
exit 1
EOF
  chmod +x "$WORK/stubbin/docker"
  DOCKER_MODE="stub"
fi

# df 桩（评审三轮 P3）：STUB_DF_FAIL=1 时 df 非零退出无输出——验证 release.sh
# 在 set -euo pipefail 下不会静默 errexit，而是走明确的底线失败分支。
# 其余情况透传真实 df。
cat > "$WORK/stubbin/df" <<'EOF'
#!/usr/bin/env bash
if [ "${STUB_DF_FAIL:-}" = "1" ]; then exit 1; fi
# 透传真实 df：stubbin 在 PATH 前段，得绕开自己
for real in /bin/df /usr/bin/df /opt/homebrew/bin/df /usr/local/bin/df; do
  [ -x "$real" ] && exec "$real" "$@"
done
echo "stub df: real df not found" >&2
exit 1
EOF
chmod +x "$WORK/stubbin/df"
echo "selftest 环境：docker compose = ${DOCKER_MODE}；仓库 = ${REPO}"

TEST_PATH="$WORK/stubbin:/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/sbin:/sbin"

# run_release <名称> [env 覆盖…] —— 在 mock 仓库里跑 release.sh，
# 输出存 $WORK/out-<名称>.log，退出码存 $WORK/rc-<名称>
run_release() {
  local name="$1"; shift
  (
    cd "$CLOUD" || exit 99
    env -i PATH="$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
      YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
      YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
      YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
      YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-$name" \
      YX_RELEASE_SKIP_ENV_CHECK=1 \
      YX_OPERATOR="selftest-op" \
      "$@" \
      bash release.sh >"$WORK/out-$name.log" 2>&1
    echo $? > "$WORK/rc-$name"
  )
}

rc_of() { cat "$WORK/rc-$1" 2>/dev/null || echo "?"; }

# lock_free —— 实测锁文件当前无人持锁（flock 探测：非阻塞拿锁成功 = 自由）。
# 锁文件本身是持久文件，「文件存在」不说明任何事，判定必须问内核。
lock_free() {
  python3 - "$CLOUD/.release-lock" <<'PYEOF'
import fcntl
import os
import sys
try:
    fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sys.exit(0)  # 拿到了——说明没人持有
    except OSError:
        sys.exit(1)  # 拿不到——有人持有
except OSError:
    sys.exit(2)
PYEOF
}

# ── 场景 1+2：并发互斥（验收标准核心演示）────────────────────────────────
echo
echo "── 场景 1+2：两个发布同时执行（A 慢部署 4s，B 在其持锁期间启动）"
(
  cd "$CLOUD" || exit 99
  env -i PATH="$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-A" \
    YX_RELEASE_SKIP_ENV_CHECK=1 \
    YX_OPERATOR="selftest-op" \
    STUB_DEPLOY_SLEEP=4 \
    bash release.sh >"$WORK/out-A.log" 2>&1
  echo $? > "$WORK/rc-A"
) &
A_BG=$!

# 等 A 拿到锁：锁是内核 flock 不是文件存在——探测「有人持有」才算 A 已持锁
tries=0
while lock_free && [ "$tries" -lt 60 ]; do
  sleep 0.25; tries=$((tries + 1))
done
if lock_free; then
  bad "场景 2 前置：A 未在 15 秒内拿到锁（out-A: $(tail -3 "$WORK/out-A.log" 2>/dev/null)）"
fi

# B 在 A 持锁期间启动——必须被明确拒绝。B 用不同的操作人标识：2b 的
# 「B 未写日志」判定靠身份区分而不是「文件存在」——A 前置检查一通过就会
# 落自己的 in_progress 行（这是合法行为），在较快的 Linux/CI 机器上这经常
# 发生在断言之前，「文件存在即失败」是隐性时序竞态（2026-12-22 CI 实证：
# macOS 全过、Linux 偶发红）。身份判定是确定性的：B 没拿到锁，日志里绝不
# 该出现 B 的操作人行。
run_release B STUB_DEPLOY_SLEEP=0.5 YX_OPERATOR=selftest-op-b
if [ "$(rc_of B)" = "3" ] && grep -q "另一个发布正在进行" "$WORK/out-B.log" \
   && grep -q "lsof" "$WORK/out-B.log"; then
  ok "场景 2（验收标准）：B 被明确拒绝——退出码 3 + 持有者信息 + fd 排查指引（$(grep '另一个发布' "$WORK/out-B.log" | head -c 100)…）"
else
  bad "场景 2：B 未被正确拒绝（rc=$(rc_of B)）——$(tail -5 "$WORK/out-B.log")"
fi
# B 被拒绝时不应写日志（没拿到锁的执行不是一次发布）。
# 判定看操作人身份：A 合法写行不影响结论；B 的行出现才是失败。
if [ -f "$REPO/docs/ops/release-log.md" ] && grep -q "selftest-op-b" "$REPO/docs/ops/release-log.md" 2>/dev/null; then
  bad "场景 2b：B 未持锁却在发布日志里留下了行（操作人 selftest-op-b）"
else
  ok "场景 2b：B 被拒不写日志（日志里没有 selftest-op-b 的行；A 合法的 in_progress 不算）"
fi

# 等 A 完成
wait "$A_BG" 2>/dev/null
if [ -f "$WORK/rc-A" ] && [ "$(cat "$WORK/rc-A")" = "0" ]; then
  ok "场景 1a：A 完整发布成功（退出码 0）"
else
  bad "场景 1a：A 未成功（rc=$(cat "$WORK/rc-A" 2>/dev/null || echo '?')）——$(tail -6 "$WORK/out-A.log")"
fi

# 验收标准：发布后日志恰好一条（in_progress 原位改写为终态，不新增行）
LOG="$REPO/docs/ops/release-log.md"
if [ -f "$LOG" ]; then
  line_count="$(grep -c '^- ' "$LOG" || true)"
  last_line="$(grep '^- ' "$LOG" | tail -1)"
  missing=""
  echo "$last_line" | grep -q "$HEAD_SHA" || missing="$missing 提交号"
  echo "$last_line" | grep -q "yx-\*:${SHORT8}-" || missing="$missing 镜像标签"
  echo "$last_line" | grep -q "selftest-op" || missing="$missing 操作人"
  echo "$last_line" | grep -q "结果 success" || missing="$missing 成功结果"
  echo "$last_line" | grep -q "备份 ok" || missing="$missing 备份结果"
  echo "$last_line" | grep -q "冒烟 pass" || missing="$missing 冒烟结果"
  echo "$last_line" | grep -q "in_progress" && missing="$missing 残留in_progress"
  if [ -z "$missing" ] && [ "$line_count" = "1" ]; then
    ok "场景 1b（验收标准）：日志恰好一条完整记录——提交/镜像/操作人/备份/冒烟/结果齐全"
    echo "      记录：$(echo "$last_line" | head -c 200)"
  else
    bad "场景 1b：日志记录缺:${missing}（行数 ${line_count}）——$last_line"
  fi
else
  bad "场景 1b：发布日志不存在"
fi

# 锁必须已释放（锁文件是持久文件，判定问内核 flock 不看文件存在）
if lock_free; then
  ok "场景 1c：发布完成后锁释放（无死锁——flock 探测自由）"
else
  bad "场景 1c：A 完成后锁仍被持有"
fi

# 锁文件与日志里的操作人一致（同一份净化值）且无未净化残留
lock_op="$(sed -n 's/^op=//p' "$CLOUD/.release-lock" 2>/dev/null | head -1)"
if [ "$lock_op" = "selftest-op" ]; then
  ok "场景 1d：锁文件操作人净化一致（op=selftest-op，与日志同源）"
else
  bad "场景 1d：锁文件 op=$lock_op（期望 selftest-op）"
fi

# ── 场景 3：锁与日志零密钥 ────────────────────────────────────────────────
echo
echo "── 场景 3：密钥泄露检查"
leak=""
grep -q "$FAKE_SECRET" "$LOG" 2>/dev/null && leak="$leak 发布日志"
ls "$CLOUD/.release-lock" >/dev/null 2>&1 && grep -q "$FAKE_SECRET" "$CLOUD/.release-lock" 2>/dev/null && leak="$leak 锁文件"
if [ -z "$leak" ]; then
  ok "场景 3：发布日志与锁文件不含 .env 密钥值"
else
  bad "场景 3：密钥泄露到:$leak"
fi

# ── 场景 4：deploy 失败 ──────────────────────────────────────────────────
echo
echo "── 场景 4：deploy.sh 失败"
run_release D STUB_DEPLOY_RC=1
dline="$(grep '^- ' "$LOG" | tail -1)"
if [ "$(rc_of D)" = "1" ] \
   && echo "$dline" | grep -q "结果 failed" \
   && echo "$dline" | grep -q "deploy.sh 失败" \
   && lock_free; then
  ok "场景 4：deploy 失败——结果 failed + 备注原因 + 锁已释放 + 日志如实记录"
else
  bad "场景 4：rc=$(rc_of D) lock_free=$(lock_free && echo yes || echo no) 行=$dline"
fi

# ── 场景 5：冒烟失败 ──────────────────────────────────────────────────────
echo
echo "── 场景 5：冒烟失败"
run_release E STUB_SMOKE_RC=1
eline="$(grep '^- ' "$LOG" | tail -1)"
if [ "$(rc_of E)" = "1" ] \
   && echo "$eline" | grep -q "冒烟 FAIL" \
   && echo "$eline" | grep -q "结果 failed"; then
  ok "场景 5：部署成功但冒烟失败——整体 failed，日志含冒烟 FAIL"
else
  bad "场景 5：rc=$(rc_of E) 行=$eline"
fi

# ── 场景 6：备份失败中止发布 ─────────────────────────────────────────────
echo
echo "── 场景 6：备份失败（exit 1）"
run_release F STUB_BACKUP_RC=1
fline="$(grep '^- ' "$LOG" | tail -1)"
if [ "$(rc_of F)" = "1" ] \
   && echo "$fline" | grep -q "备份 not_run" \
   && echo "$fline" | grep -q "发布前备份失败" \
   && echo "$fline" | grep -q "结果 failed" \
   && grep -q "没有备份底牌不部署" "$WORK/out-F.log"; then
  ok "场景 6：备份失败——发布中止，deploy 未执行（备注指明备份失败）"
else
  bad "场景 6：rc=$(rc_of F) 行=$fline out=$(tail -3 "$WORK/out-F.log")"
fi

# ── 场景 7：备份 exit 3（未配置异地）警告放行 ────────────────────────────
echo
echo "── 场景 7：备份无异地目标（exit 3）"
run_release G STUB_BACKUP_RC=3 STUB_DEPLOY_SLEEP=0.3
gline="$(grep '^- ' "$LOG" | tail -1)"
if [ "$(rc_of G)" = "0" ] && echo "$gline" | grep -q "ok-no-offsite" && echo "$gline" | grep -q "结果 success"; then
  ok "场景 7：备份无异地副本——警告放行，日志如实记 ok-no-offsite"
else
  bad "场景 7：rc=$(rc_of G) 行=$gline"
fi

# ── 场景 8：崩溃恢复（kill -9 主进程 → 子进程持锁 + in_progress 墓碑）─────
echo
echo "── 场景 8：持锁主进程被 kill -9"
rm -f "$WORK/deploy-marker-H"
(
  cd "$CLOUD" || exit 99
  env -i PATH="$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-H" \
    YX_RELEASE_SKIP_ENV_CHECK=1 \
    YX_OPERATOR="selftest-op" \
    STUB_DEPLOY_SLEEP=6 \
    STUB_DEPLOY_MARKER="$WORK/deploy-marker-H" \
    bash release.sh >/dev/null 2>&1
) &
H_BG=$!
# 等 deploy 桩自己写下启动 marker——这是「deploy 子进程已被 fork 且在跑」的
# 精确判据（评审二轮：备份产物出现只说明 backup 阶段在跑，早几毫秒读锁 kill
# 会打到「deploy 还没起」的窗口，场景 8a 偶发误报）。
# 持有者 pid 必须在这之后才读：锁文件是持久文件，发布启动前的旧内容（上一场
# 发布的 pid）一直在里面——先读 pid 会拿到 stale pid，kill 打空（selftest 首跑实证）。
tries=0
while [ ! -f "$WORK/deploy-marker-H" ] && [ "$tries" -lt 60 ]; do
  sleep 0.25; tries=$((tries + 1))
done
holder_pid="$(sed -n 's/^pid=//p' "$CLOUD/.release-lock" 2>/dev/null | head -1)"
case "$holder_pid" in
  ''|*[!0-9]*)
    bad "场景 8 前置：没等到持锁者 pid（锁文件内容：$(cat "$CLOUD/.release-lock" 2>/dev/null | tr '\n' ' ')）"
    ;;
  *)
    kill -9 "$holder_pid" 2>/dev/null
    kill -9 "$H_BG" 2>/dev/null
    wait "$H_BG" 2>/dev/null
    sleep 0.3
    # in_progress 墓碑：SIGKILL 不可捕获，留下的 in_progress 行是唯一真实证据
    tombstone_line="$(grep 'in_progress' "$LOG" 2>/dev/null | tail -1)"
    if [ -n "$tombstone_line" ] && echo "$tombstone_line" | grep -q "pid=$holder_pid"; then
      ok "场景 8t：kill -9 后留下 in_progress 墓碑（pid=$holder_pid 可对照锁文件）"
    else
      bad "场景 8t：无墓碑或 pid 不符——行=$tombstone_line"
    fi
    # 主进程死了，但 deploy 子进程（stub sleep 6）继承锁 fd 还活着——锁必须仍被持有。
    # 这是设计语义：工作确实还没完，后来者不该踩着半成品继续部署。
    run_release I STUB_DEPLOY_SLEEP=0.3
    if [ "$(rc_of I)" = "3" ] && grep -q "另一个发布正在进行" "$WORK/out-I.log"; then
      ok "场景 8a：kill -9 主进程后锁仍被部署子进程持有——新发布被正确拒绝"
    else
      bad "场景 8a：rc=$(rc_of I)（期望 3）——$(tail -4 "$WORK/out-I.log")"
    fi
    # 子进程退出（sleep 6 结束）后 fd 关闭，内核锁自动释放——不需任何回收逻辑
    tries=0
    while ! lock_free && [ "$tries" -lt 48 ]; do
      sleep 0.25; tries=$((tries + 1))
    done
    if lock_free; then
      run_release I2 STUB_DEPLOY_SLEEP=0.3
      if [ "$(rc_of I2)" = "0" ]; then
        ok "场景 8b：部署子进程退出后内核锁自动释放——后续发布成功（零回收代码）"
      else
        bad "场景 8b：rc=$(rc_of I2)——$(tail -4 "$WORK/out-I2.log")"
      fi
      # I2 成功不能误把 H 的墓碑改成 success——墓碑必须仍是 in_progress
      if grep 'in_progress' "$LOG" 2>/dev/null | grep -q "pid=$holder_pid"; then
        ok "场景 8c：后续成功发布原位替换的是自己的行——旧墓碑原样保留"
      else
        bad "场景 8c：pid=$holder_pid 的墓碑消失或被改写——原位替换命中了错误的行"
      fi
    else
      bad "场景 8b 前置：部署子进程退出后锁仍未释放（内核 flock 语义失效？）"
    fi
    ;;
esac

# ── 场景 9：锁文件陈旧/垃圾内容不影响持锁判定 ───────────────────────────
echo
echo "── 场景 9：锁文件垃圾内容（flock 语义在 fd 不在文件内容）"
printf 'pid=99999999\nop=ghost\nstart=1\n' > "$CLOUD/.release-lock"
run_release J STUB_DEPLOY_SLEEP=0.3
if [ "$(rc_of J)" = "0" ]; then
  ok "场景 9：锁文件里有陈旧持有者信息但无人持锁——发布正常进行（判定只信内核锁）"
else
  bad "场景 9：rc=$(rc_of J)——$(tail -4 "$WORK/out-J.log")"
fi

# ── 场景 10：双人闸门口径竞抢，恰好一个成功 ────────────────────────────
echo
echo "── 场景 10：两个发布同一时刻放行（闸门同步）"
GATE="$WORK/deploy-gate"
rm -f "$GATE"
(
  cd "$CLOUD" && env -i PATH="$TEST_PATH" HOME="$HOME" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-K1" \
    YX_RELEASE_SKIP_ENV_CHECK=1 \
    YX_OPERATOR="selftest-op" \
    STUB_DEPLOY_GATE="$GATE" STUB_DEPLOY_SLEEP=1 bash release.sh >"$WORK/out-K1.log" 2>&1
  echo $? > "$WORK/rc-K1"
) &
K1_BG=$!
(
  cd "$CLOUD" && env -i PATH="$TEST_PATH" HOME="$HOME" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-K2" \
    YX_RELEASE_SKIP_ENV_CHECK=1 \
    YX_OPERATOR="selftest-op" \
    STUB_DEPLOY_GATE="$GATE" STUB_DEPLOY_SLEEP=1 bash release.sh >"$WORK/out-K2.log" 2>&1
  echo $? > "$WORK/rc-K2"
) &
K2_BG=$!
# 等两边都过了锁判定（其中一个被拒的会很快退出；胜者在闸门前等放行）
sleep 3
# 开闸：胜者继续部署；被拒者早就退出了
touch "$GATE"
wait "$K1_BG" 2>/dev/null; wait "$K2_BG" 2>/dev/null
sleep 0.2
k1="$(cat "$WORK/rc-K1" 2>/dev/null || echo '?')"
k2="$(cat "$WORK/rc-K2" 2>/dev/null || echo '?')"
wins=0; rejects=0
[ "$k1" = "0" ] && wins=$((wins + 1))
[ "$k2" = "0" ] && wins=$((wins + 1))
[ "$k1" = "3" ] && rejects=$((rejects + 1))
[ "$k2" = "3" ] && rejects=$((rejects + 1))
if [ "$wins" = "1" ] && [ "$rejects" = "1" ]; then
  ok "场景 10：闸门口径竞抢——恰好一个成功（rc ${k1}/${k2}），另一个被明确拒绝（rc 3）"
else
  bad "场景 10：rc K1=$k1 K2=${k2}（期望一 0 一 3）——$(tail -2 "$WORK/out-K1.log") / $(tail -2 "$WORK/out-K2.log")"
fi

# ── 场景 11：前置门禁——脏工作树（非豁免文件）─────────────────────────────
echo
echo "── 场景 11：脏工作树拒绝"
log_lines_before="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
echo dirty > "$REPO/deploy/cloud/docker-compose.yml.dirty-marker"
run_release L STUB_DEPLOY_SLEEP=0.3
log_lines_after="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
rm -f "$REPO/deploy/cloud/docker-compose.yml.dirty-marker"
if [ "$(rc_of L)" = "1" ] \
   && grep -q "构建溯源检查未通过" "$WORK/out-L.log" \
   && [ "$log_lines_before" = "$log_lines_after" ]; then
  ok "场景 11：脏工作树——前置检查拒绝，不写日志、不部署（零副作用）"
else
  bad "场景 11：rc=$(rc_of L) 日志行 ${log_lines_before}→${log_lines_after}——$(tail -4 "$WORK/out-L.log")"
fi

# ── 场景 12：操作人注入防护（评审 P2-6）───────────────────────────────────
echo
echo "── 场景 12：YX_OPERATOR 含日志分隔符注入"
log_lines_before="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
run_release M STUB_DEPLOY_SLEEP=0.3 YX_OPERATOR='alice | 结果 success | injected'
log_lines_after="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
mline="$(grep '^- ' "$LOG" | tail -1)"
# 操作人字段（「操作人 」与「@」之间）必须不含竖线——竖线是字段分隔符，
# 剥不掉就能伪造整条日志的其余字段（评审实测注入成功，现已修复）。
op_field="$(printf '%s' "$mline" | sed -n 's/.*| 操作人 \([^@]*\)@.*/\1/p')"
case "$op_field" in
  *'|'*) inj=bad ;;
  *)     inj=ok ;;
esac
# 字段结构完整性：「| 结果 」在全行必须恰好出现一次（真字段）。注入文本里
# 的「结果 success」若连分隔符一起漏进来会出现第二次——伪造字段成立。
result_fields="$(printf '%s' "$mline" | grep -o '| 结果 ' | wc -l | tr -d ' ')"
if [ "$inj" = ok ] && [ "$(rc_of M)" = "0" ] && [ $((log_lines_after - log_lines_before)) = 1 ] \
   && [ "$result_fields" = "1" ] && echo "$mline" | grep -q '结果 success'; then
  ok "场景 12：操作人注入被净化——操作人字段 '${op_field}' 无分隔符，「| 结果 」恰好一处（真字段）"
else
  bad "场景 12：rc=$(rc_of M) 操作人字段='${op_field}' 结果字段数=${result_fields} 行=$mline"
fi

# ── 场景 13：审计门槛——操作人为 root 拒绝发布（评审 P2-6）──────────────────
echo
echo "── 场景 13：操作人 root 拒绝（共享 root 登录无审计）"
log_lines_before="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
run_release N STUB_DEPLOY_SLEEP=0.3 YX_OPERATOR=root
log_lines_after="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
if [ "$(rc_of N)" = "2" ] && grep -q "YX_OPERATOR" "$WORK/out-N.log" \
   && [ "$log_lines_before" = "$log_lines_after" ]; then
  ok "场景 13：操作人解析为 root——退出码 2 拒绝发布、不写日志（要求显式身份）"
else
  bad "场景 13：rc=$(rc_of N)（期望 2）日志行 ${log_lines_before}→${log_lines_after}——$(tail -3 "$WORK/out-N.log")"
fi

# ── 场景 14：相对路径调用（评审 P3-8）──────────────────────────────────────
echo
echo "── 场景 14：bash deploy/cloud/release.sh（cwd=仓库根）"
(
  cd "$REPO" || exit 99
  env -i PATH="$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-rel" \
    YX_RELEASE_SKIP_ENV_CHECK=1 \
    YX_OPERATOR="selftest-op" \
    STUB_DEPLOY_SLEEP=0.3 \
    bash deploy/cloud/release.sh >"$WORK/out-rel.log" 2>&1
  echo $? > "$WORK/rc-rel"
)
if [ "$(cat "$WORK/rc-rel" 2>/dev/null)" = "0" ]; then
  ok "场景 14：相对路径调用（cwd=仓库根）正常完成——\$0 已规范化"
else
  bad "场景 14：rc=$(cat "$WORK/rc-rel" 2>/dev/null || echo '?')——$(tail -3 "$WORK/out-rel.log")"
fi

# ── 场景 15：SIGTERM 记 aborted（可捕获信号终态化墓碑）────────────────────
echo
echo "── 场景 15：SIGTERM 杀掉部署中的发布"
(
  cd "$CLOUD" || exit 99
  env -i PATH="$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-T" \
    YX_RELEASE_SKIP_ENV_CHECK=1 \
    YX_OPERATOR="selftest-op" \
    STUB_DEPLOY_SLEEP=8 \
    bash release.sh >/dev/null 2>&1
) &
T_BG=$!
tries=0
while [ -z "$(ls "$WORK/backups-T" 2>/dev/null)" ] && [ "$tries" -lt 60 ]; do
  sleep 0.25; tries=$((tries + 1))
done
t_pid="$(sed -n 's/^pid=//p' "$CLOUD/.release-lock" 2>/dev/null | head -1)"
case "$t_pid" in
  ''|*[!0-9]*)
    bad "场景 15 前置：没拿到持锁 pid"
    ;;
  *)
    kill -TERM "$t_pid" 2>/dev/null
    # TERM trap 触发 exit → EXIT trap 记 aborted；等 deploy 孤儿退出后锁释放
    tries=0
    while ! lock_free && [ "$tries" -lt 60 ]; do sleep 0.25; tries=$((tries + 1)); done
    wait "$T_BG" 2>/dev/null
    aborted_line="$(grep 'pid='"$t_pid" "$LOG" 2>/dev/null | tail -1)"
    # pid 备注只存在于原位替换前的 in_progress 行；终态行 pid 被剥掉。
    # 找这一行的方法：流产行必含「结果 aborted」且时间在这次发布窗口——
    # 直接找最新 aborted 行并验证它不含 in_progress。
    last_aborted="$(grep '结果 aborted' "$LOG" 2>/dev/null | tail -1)"
    if [ -n "$last_aborted" ] && echo "$last_aborted" | grep -q '脚本中断' \
       && ! echo "$last_aborted" | grep -q 'in_progress'; then
      ok "场景 15：SIGTERM——墓碑原位改写为 aborted（可捕获信号不留 in_progress）"
    else
      bad "场景 15：最新 aborted 行不符合预期——$last_aborted"
    fi
    ;;
esac

# ── 场景 16：备份产物核验（评审 P2-2：rc 自述成功但产物残缺）──────────────
echo
echo "── 场景 16：备份 rc=0 但产物无 manifest"
run_release P STUB_BACKUP_NO_MANIFEST=1 STUB_DEPLOY_SLEEP=0.3
pline="$(grep '^- ' "$LOG" | tail -1)"
if [ "$(rc_of P)" = "1" ] \
   && echo "$pline" | grep -q "备份产物核验失败" \
   && echo "$pline" | grep -q "结果 failed" \
   && echo "$pline" | grep -q "备份 invalid" \
   && ! grep -q "stub deploy 完成" "$WORK/out-P.log"; then
  ok "场景 16：产物残缺——按没有底牌中止，deploy 未执行，日志备份字段如实写 invalid"
else
  bad "场景 16：rc=$(rc_of P) 行=$pline out=$(tail -3 "$WORK/out-P.log")"
fi

# ── 场景 16b：产物文件在但 manifest 内容损坏（评审二轮 P3-5 内容核验）────
echo
echo "── 场景 16b：备份 rc=0 但 manifest 不可解析"
run_release PB STUB_BACKUP_BAD_MANIFEST=1 STUB_DEPLOY_SLEEP=0.3
pbline="$(grep '^- ' "$LOG" | tail -1)"
if [ "$(rc_of PB)" = "1" ] \
   && echo "$pbline" | grep -q "备份 invalid" \
   && echo "$pbline" | grep -q "结果 failed" \
   && ! grep -q "stub deploy 完成" "$WORK/out-PB.log"; then
  ok "场景 16b：manifest 损坏——存在非空不算数，内容核验拦下，deploy 未执行"
else
  bad "场景 16b：rc=$(rc_of PB) 行=$pbline out=$(tail -3 "$WORK/out-PB.log")"
fi

# ── 场景 16c/16d/16e：评审三轮 P3 两个错位形态 + manifest 类型混淆 ─────────
# 16c：backup rc=0 但连输出根目录都没创建——ls 非零若无 || true 兜底，set -e
# 会把脚本杀成通用 aborted/not_run，而不是如实的 invalid/failed。
echo
echo "── 场景 16c：备份 rc=0 但输出根目录完全缺失"
run_release PN STUB_BACKUP_NO_DIR=1 STUB_DEPLOY_SLEEP=0.3
pnline="$(grep '^- ' "$LOG" | tail -1)"
if [ "$(rc_of PN)" = "1" ] \
   && echo "$pnline" | grep -q "备份 invalid" \
   && echo "$pnline" | grep -q "结果 failed" \
   && grep -q "备份产物核验失败" "$WORK/out-PN.log" \
   && ! grep -q "stub deploy 完成" "$WORK/out-PN.log"; then
  ok "场景 16c：输出根目录缺失——统一落入产物核验失败分支（invalid/failed + 明确 FAIL 诊断）"
else
  bad "场景 16c：rc=$(rc_of PN) 行=$pnline out=$(tail -3 "$WORK/out-PN.log")"
fi

# 16d/16e：manifest 是 JSON 字符串/数组——没有 isinstance(m, dict) 前置时
# 子串/元素匹配能蒙混通过「必要字段齐全」，会带着假底牌去部署。
echo
echo "── 场景 16d/16e：manifest 顶层非对象（字符串/数组）"
s16de_fail=""
for tcase in STR ARR; do
  run_release "P$tcase" "STUB_BACKUP_${tcase}_MANIFEST=1" STUB_DEPLOY_SLEEP=0.3
  tline="$(grep '^- ' "$LOG" | tail -1)"
  if [ "$(rc_of "P$tcase")" != "1" ] \
     || ! echo "$tline" | grep -q "备份 invalid" \
     || grep -q "stub deploy 完成" "$WORK/out-P$tcase.log"; then
    s16de_fail="$s16de_fail $tcase(rc=$(rc_of "P$tcase"))"
  fi
done
if [ -z "$s16de_fail" ]; then
  ok "场景 16d/16e：manifest 为 JSON 字符串/数组——isinstance 前置拦下，不蒙混放行"
else
  bad "场景 16d/16e：非对象 manifest 未被拦——$s16de_fail"
fi

# ── 场景 20：df 非零退出时的诊断完整性（评审三轮 P3）────────────────────────
# df 自身失败在 set -euo pipefail 下曾静默 errexit：安全结果对（失败关闭），
# 但没有任何 [release] FAIL 诊断、日志无记录。修复后必须走明确失败分支。
echo
echo "── 场景 20：df 非零退出——明确 FAIL 诊断而非静默中断"
log_lines_before="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
run_release DF STUB_DF_FAIL=1 STUB_DEPLOY_SLEEP=0.3
log_lines_after="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
if [ "$(rc_of DF)" = "1" ] \
   && grep -q "FAIL: 备份盘剩余空间读不到" "$WORK/out-DF.log" \
   && [ "$log_lines_before" = "$log_lines_after" ] \
   && ! grep -q "yx-backup" "$WORK/out-DF.log" 2>/dev/null; then
  ok "场景 20：df 失败——明确 FAIL 诊断、前置零副作用（无日志无备份无部署）"
else
  bad "场景 20：rc=$(rc_of DF) 日志行 ${log_lines_before}→${log_lines_after}——$(tail -4 "$WORK/out-DF.log")"
fi

# ── 场景 17：A5 校验前置（评审 P2-4：非法开关真值前置拦下）────────────────
echo
echo "── 场景 17：A5 非法开关（YX_A5_PILOT_ON=0）"
log_lines_before="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
run_release Q STUB_DEPLOY_SLEEP=0.3 YX_A5_PILOT_ON=0
log_lines_after="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
if [ "$(rc_of Q)" = "1" ] && grep -q "A5 派生校验未通过" "$WORK/out-Q.log" \
   && [ "$log_lines_before" = "$log_lines_after" ]; then
  ok "场景 17：A5 非法配置在前置被拒（不写日志、不备份、不部署）"
else
  bad "场景 17：rc=$(rc_of Q) 日志行 ${log_lines_before}→${log_lines_after}——$(tail -4 "$WORK/out-Q.log")"
fi

# ── 场景 18：smoke.sh 费用静态约束（评审 P1）──────────────────────────────
echo
echo "── 场景 18：smoke.sh 真实费用面只在 --llm-chain 门内（静态断言）"
python3 - "$HERE/smoke.sh" >"$WORK/smoke-static.out" 2>&1 <<'PYEOF'
import sys
src = open(sys.argv[1], encoding="utf-8").read()
errs = []
# 生图调用是真实计费面：全文必须恰好出现一次，且出现在 LLM_CHAIN 门定义之后
img_pos = src.find("v1/images/generations")
if img_pos < 0:
    errs.append("images/generations 不存在（探针被误删？）")
elif src.find("v1/images/generations", img_pos + 1) >= 0:
    errs.append("images/generations 出现多次——存在门外的第二条计费路径")
gate_pos = src.find('if [ "$LLM_CHAIN" = "1" ]; then')
if gate_pos < 0:
    errs.append("LLM_CHAIN 门不存在")
elif img_pos >= 0 and img_pos < gate_pos:
    errs.append("images/generations 出现在 LLM_CHAIN 门之前——默认路径会触费")
# 默认（无 --llm-chain）运行的接线验证段不得含 chat/completions 调用
wiring_end = src.find("GW_WIRING_OK")
chat_pos = src.find("v1/chat/completions")
if wiring_end > 0 and 0 <= chat_pos < wiring_end:
    errs.append("chat/completions 出现在接线验证段——默认路径触费")
# 文案一致性：头注不许再说「不产生任何真实费用」这种无条件断言
if "不产生任何真实费用" in src:
    errs.append("头注仍含「不产生任何真实费用」无条件文案")
if errs:
    print("; ".join(errs))
    sys.exit(1)
print("static-ok")
sys.exit(0)
PYEOF
if [ -s "$WORK/smoke-static.out" ] && grep -q '^static-ok$' "$WORK/smoke-static.out"; then
  ok "场景 18：生图/文本探针均在 --llm-chain 门内，默认路径零模型调用（静态证明）"
else
  bad "场景 18：$(cat "$WORK/smoke-static.out")"
fi

# release.sh 默认冒烟不得传 --llm-chain（静态断言调用链）
if grep -n 'bash "$SMOKE_SCRIPT"' "$HERE/release.sh" | grep -q 'llm-chain'; then
  bad "场景 18b：release.sh 默认冒烟调用里硬编码了 --llm-chain"
else
  ok "场景 18b：release.sh 默认冒烟不传 --llm-chain（只在操作人显式加时经 smoke_args 转发）"
fi

# 运行时断言：显式 --llm-chain 时桩 smoke 必须收到该参数；默认调用不得收到。
# run_release 的额外参数全是 env 覆盖，不能传发布 flag——直接内联一次调用：
(
  cd "$CLOUD" || exit 99
  env -i PATH="$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-lc" \
    YX_RELEASE_SKIP_ENV_CHECK=1 \
    YX_OPERATOR="selftest-op" \
    STUB_DEPLOY_SLEEP=0.3 \
    bash release.sh --llm-chain >"$WORK/out-lc.log" 2>&1
  echo $? > "$WORK/rc-lc"
)
if [ "$(cat "$WORK/rc-lc" 2>/dev/null)" = "0" ] \
   && grep -q 'stub args: --quick --llm-chain' "$WORK/out-lc.log"; then
  ok "场景 18c：显式 --llm-chain 正确转发进冒烟（桩回显确认）"
else
  bad "场景 18c：rc=$(cat "$WORK/rc-lc" 2>/dev/null || echo '?')——$(grep 'stub args' "$WORK/out-lc.log" 2>/dev/null || tail -2 "$WORK/out-lc.log")"
fi
run_release LD STUB_DEPLOY_SLEEP=0.3
if grep -q 'stub args: --quick' "$WORK/out-LD.log" && ! grep -q 'llm-chain' "$WORK/out-LD.log"; then
  ok "场景 18d：默认发布冒烟只带 --quick（无 --llm-chain，零费用语义落实）"
else
  bad "场景 18d：$(grep 'stub args' "$WORK/out-LD.log" 2>/dev/null || tail -2 "$WORK/out-LD.log")"
fi

# ── 场景 19：计量闸运行期零到达（评审二轮 P1/P2 核心回归）─────────────────
# 场景 18 的静态文本检查抓不住「bad() 后继续执行」这类失效——计量闸是否阻断
# 必须用运行期证据：真实 smoke.sh + 假 docker（注入缺失/空白计量环境）+ 本地
# HTTP 观测端点，断言 chat/images 到达次数为 0 且非零退出。
echo
echo "── 场景 19：--llm-chain 计量闸运行期阻断（真实 smoke.sh + 本地观测端点）"
if ! command -v node >/dev/null 2>&1; then
  bad "场景 19 前置：node 不存在——smoke 的探针是 node -e 脚本，无法做运行期验证"
else
  SMKW="$WORK/smoke-runtime"
  mkdir -p "$SMKW"
  # 真实 smoke.sh 逐字节拷贝 + 最小 .env（合成密钥）
  cp "$HERE/smoke.sh" "$SMKW/smoke.sh"
  printf 'LITELLM_MASTER_KEY=synthetic-master-key-not-real\n' > "$SMKW/.env"

  # 本地 HTTP 观测端点：逐请求记录 method+path 到 OBSLOG；按路径回契约形状
  cat > "$SMKW/observer.py" <<'PYEOF'
import json
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

log_path, port_file = sys.argv[1], sys.argv[2]

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _rec(self):
        with open(log_path, "a") as fh:
            fh.write(self.command + " " + self.path + "\n")

    def _send(self, obj):
        body = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._rec()
        if self.path == "/healthz":
            return self._send({"ok": True})
        if self.path == "/v1/models":
            return self._send({"data": []})
        if self.path == "/api/materials":
            return self._send([{"id": "m1"}])
        self._send({})

    def do_POST(self):
        self._rec()
        n = int(self.headers.get("Content-Length") or 0)
        if n:
            self.rfile.read(n)
        if self.path == "/key/generate":
            return self._send({"key": "vk-synthetic"})
        self._send({"url": "data:image/png;base64,xx", "b64_json": "xx",
                    "choices": [{"message": {"content": "pong"}}]})

srv = HTTPServer(("127.0.0.1", 0), H)
with open(port_file, "w") as fh:
    fh.write(str(srv.server_address[1]))
srv.serve_forever()
PYEOF

  # 假 docker：拦截 docker exec。
  #   litellm 容器 → 按 FAKE_METER_MODE 回复计量环境（缺失/空白/齐全）；
  #   node -e 探针 → 把硬编码内网地址改写到观测端点后本机执行（记录调用）。
  cat > "$SMKW/docker" <<'FAKEEOF'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_DOCKER_LOG"
if [ "$1" = "exec" ]; then
  shift
  kval=""
  while [ $# -gt 0 ]; do
    case "$1" in
      -e)
        case "$2" in K=*) kval="${2#K=}" ;; esac
        shift 2 ;;
      yx-cloud-litellm-1)
        # 计量环境探针：容器内 python3 输出 METERJSON:<json 数组>（评审四轮
        # 协议改造后真实 smoke 的取值方式）。桩用 python3 json.dumps 逐字节
        # 保真注入值——帧错位/echo 转义是否还存在，由矩阵里含 |、\174、
        # 尾随 LF 的注入值实测裁决，不靠桩手下留情。
        emit_json() {
          # $1=URL $2=TOKEN——赋值前缀直接作用于 python3 子进程，导出语义确定
          FAKE_METER_URL="$1" FAKE_METER_TOK="$2" python3 -c '
import json, os
print("METERJSON:" + json.dumps([os.environ.get("FAKE_METER_URL") or "", os.environ.get("FAKE_METER_TOK") or ""]))
'
        }
        case "${FAKE_METER_MODE:-missing}" in
          ok)
            emit_json "http://spawner:8080" "synthetic-budget-token" ;;
          blank)
            emit_json "http://spawner:8080" "   " ;;
          blankboth)
            emit_json "   " "   " ;;
          execfail)
            # 容器内 python3 缺失/执行失败——无任何输出，失败关闭
            exit 1 ;;
          garbage)
            # 进程跑成功但输出不是协议帧（比如 python 版本不符报错混入 stdout）
            printf 'METERJSON:not-json-at-all\n' ;;
          noise-pre)
            # stdout 污染（评审五轮 P2-1）：合法前置 banner + 合法帧——严格单帧
            # 协议下必须失败关闭（故意不容忍，闸的严格性优于兼容性）
            printf 'WARNING: some container startup banner\n'
            emit_json "http://spawner:8080" "synthetic-budget-token" ;;
          noise-post)
            emit_json "http://spawner:8080" "synthetic-budget-token"
            printf 'some trailing diagnostic noise\n' ;;
          forged-after)
            # 真实非法行（空 token）+ 后置伪造合法帧——逐行扫描 last-wins 时代
            # 这条是假绿元凶；严格单帧下两行输出直接拒绝
            emit_json "http://spawner:8080" ""
            printf 'METERJSON:["http://spawner:8080", "synthetic-budget-token"]\n' ;;
          lone-pretty)
            # 单独伪造帧的多行 pretty 变体——物理多行，严格单帧拒绝
            printf 'METERJSON:[\n  "http://spawner:8080",\n  "synthetic-budget-token"\n]\n' ;;
          hang)
            # 取值挂起（评审五轮 P2-2）：无输出挂 30 秒——8 秒看门狗应先杀
            sleep 30 ;;
          hang-after)
            # 先输出合法帧再挂起——命令替换等 EOF 时代会卡住；超时看门狗拒绝
            emit_json "http://spawner:8080" "synthetic-budget-token"
            sleep 30 ;;
          missing)
            emit_json "" "" ;;
          custom)
            emit_json "${FAKE_METER_URL:-}" "${FAKE_METER_TOK:-}" ;;
          *)
            emit_json "" "" ;;
        esac
        exit 0 ;;
      yx-cloud-spawner-1)
        shift
        [ "$1" = "node" ] && shift
        [ "$1" = "-e" ] && shift
        script="$1"
        # 探针地址改写到观测端点（评审三轮 P2 + 2026-12-22 修复）：
        # smoke.sh 的探针经 process.env.IPBASE 动态拼接内网地址（预发复用
        # 参数化，工作包 1-5），不再是字面量 172.32.40.10——静态字符串替换
        # 自参数化起就替换不到任何东西，探针永远打不到观测端点（场景 19g/19b
        # 全平台变红的病根；release-selftest 不在 CI 里，破损一直没人发现）。
        # 修法：按探针源码里 URL 前缀表达式的逐字形态替换（python3 做替换，
        # 引号/换行不可能错位），表达式形态变化时替换不到 → 探针失败 →
        # 对照组立刻变红（自曝，不会静默失效）。
        script="$(printf '%s' "$script" | python3 -c '
import sys
s = sys.stdin.read()
port = sys.argv[1]
a = chr(34) + "http://" + chr(34) + " + process.env.IPBASE + " + chr(34) + ".10:4000"
b = chr(34) + "http://" + chr(34) + " + process.env.IPBASE + " + chr(34) + ".11:8896"
s = s.replace(a, chr(34) + "http://127.0.0.1:" + port)
s = s.replace(b, chr(34) + "http://127.0.0.1:" + port)
sys.stdout.write(s)
' "${OBSERVER_PORT}")"
        K="$kval" node -e "$script"
        exit $? ;;
      *)
        echo "fake docker: unhandled container $1" >&2
        exit 1 ;;
    esac
  done
fi
if [ "$1" = "compose" ]; then exit 0; fi
echo "fake docker: unsupported $*" >&2
exit 1
FAKEEOF
  chmod +x "$SMKW/docker"

  # 起观测端点
  OBSLOG="$SMKW/observed.log"
  : > "$OBSLOG"
  python3 "$SMKW/observer.py" "$OBSLOG" "$SMKW/port" &
  OBS_PID=$!
  tries=0
  while [ ! -s "$SMKW/port" ] && [ "$tries" -lt 40 ]; do sleep 0.1; tries=$((tries+1)); done
  OBSERVER_PORT="$(cat "$SMKW/port" 2>/dev/null)"

  run_meter_case() {
    # $1=case 名 $2=FAKE_METER_MODE $3=locale（C 或 C.UTF-8；空=不传）
    # custom 模式时调用方先设 FAKE_METER_URL/FAKE_METER_TOK（函数内 export 透传）
    : > "$OBSLOG"
    local out rc
    out="$(cd "$SMKW" && env -i PATH="$SMKW:/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin" HOME="$HOME" \
      OBSERVER_PORT="$OBSERVER_PORT" FAKE_METER_MODE="$2" FAKE_DOCKER_LOG="$SMKW/docker-calls.log" \
      LC_ALL="${3:-}" LANG="${3:-}" \
      FAKE_METER_URL="${FAKE_METER_URL:-}" FAKE_METER_TOK="${FAKE_METER_TOK:-}" \
      YX_SMOKE_BASE_URL="http://127.0.0.1:$OBSERVER_PORT" YX_SMOKE_RESOLVE=off \
      bash smoke.sh --llm-chain --quick 2>&1)"
    rc=$?
    echo "$out" > "$SMKW/out-$1.log"
    echo "$rc" > "$SMKW/rc-$1"
  }

  count_arrivals() { # $1=path 片段
    # grep -c 零匹配时既输出 0 又以 1 退出——不能加 || echo 0，否则输出两行
    # 拼成 "0\n0"，数值比较全部失真（首轮自测实证）
    grep -c "$1" "$OBSLOG" 2>/dev/null || true
  }

  s19_fail=""
  for mc in missing blank blankboth execfail; do
    run_meter_case "$mc" "$mc"
    rc="$(cat "$SMKW/rc-$mc")"
    chat_n="$(count_arrivals 'chat/completions')"
    img_n="$(count_arrivals 'images/generations')"
    if [ "$rc" = "0" ]; then
      s19_fail="$s19_fail ${mc}:rc=0(应非零)"
    fi
    if [ "$chat_n" != "0" ] || [ "$img_n" != "0" ]; then
      s19_fail="$s19_fail ${mc}:chat=${chat_n}/img=${img_n}(应0)"
    fi
  done
  if [ -z "$s19_fail" ]; then
    ok "场景 19a：计量缺失/纯空白/exec 失败四形态——rc 非零且 chat/images 零到达（阻断真实生效）"
  else
    bad "场景 19a：计量闸未阻断——$s19_fail"
  fi

  # Unicode 空白矩阵（评审三轮 P1/P2 核心）：U+00A0/U+202F/U+3000 在 shell 的
  # locale 字符类里不算空白（C locale 与 macOS bash 3.2 下全军覆没，C.UTF-8
  # 下 NBSP/NNBSP 仍漏），但真实钩子的 Python .strip() 全部剥掉判为未配置——
  # 假绿放行付费探针是评审三轮的阻断项。注入值由 python3 \u 转义生成（源码里
  # 写不可见字符既脆弱又不可读），oracle 直接用 Python .strip() 同源语义复核
  # 「该注入在真实钩子里确实判为禁用」，再断言 smoke 拒绝+零到达。
  # 每种字符 × TOKEN/URL 两个位置 × C/C.UTF-8 两种 locale = 12 例。
  s19u_fail=""
  s19u_count=0
  for ucp in 00a0 202f 3000; do
    UVAL="$(python3 -c "print('\\u$ucp' * 3, end='')")"
    for upos in tok url; do
      case "$upos" in
        tok) FAKE_METER_URL="http://spawner:8080"; FAKE_METER_TOK="$UVAL" ;;
        url) FAKE_METER_URL="$UVAL";       FAKE_METER_TOK="synthetic-budget-token" ;;
      esac
      # oracle：注入值在真实钩子 strip 语义下必须判为空白/非法，否则这个用例
      # 本身无效（不重写空白定义——直接调 python 同源语义）
      oracle_ok=0
      case "$upos" in
        tok) printf '%s' "$UVAL" | python3 -c 'import sys; sys.exit(0 if not sys.stdin.read().strip() else 1)' && oracle_ok=1 ;;
        url) oracle_ok=1 ;;  # URL 侧 oracle 是格式白名单自身（非 http(s) 开头即拒），无需另证
      esac
      for uloc in C C.UTF-8; do
        uc_name="u${ucp}-${upos}-${uloc}"
        run_meter_case "$uc_name" custom "$uloc"
        rc="$(cat "$SMKW/rc-$uc_name")"
        chat_n="$(count_arrivals 'chat/completions')"
        img_n="$(count_arrivals 'images/generations')"
        s19u_count=$((s19u_count+1))
        if [ "$oracle_ok" != "1" ]; then
          s19u_fail="$s19u_fail ${uc_name}:oracle失效"
        fi
        if [ "$rc" = "0" ]; then
          s19u_fail="$s19u_fail ${uc_name}:rc=0(应非零)"
        fi
        if [ "$chat_n" != "0" ] || [ "$img_n" != "0" ]; then
          s19u_fail="$s19u_fail ${uc_name}:chat=${chat_n}/img=${img_n}(应0)"
        fi
      done
    done
  done
  unset FAKE_METER_URL FAKE_METER_TOK
  if [ -z "$s19u_fail" ]; then
    ok "场景 19d：Unicode 空白（U+00A0/U+202F/U+3000 × token/url × C/C.UTF-8，${s19u_count} 例）——全部非零退出且 chat/images 零到达（strip 绕过面封闭）"
  else
    bad "场景 19d：Unicode 空白未阻断——$s19u_fail"
  fi

  # 帧错位矩阵（评审四轮 P1 核心）：旧 echo|partition 协议下，URL 自带 |
  # 会把空 token 错位成「非空 token」假绿放行付费探针；dash echo 还会把
  # 字面 \174 转义成 |。JSON 取值协议在结构上消除分隔符问题——这些注入
  # 值逐字节保真到达宿主校验器，token 为空就必须拒绝，与 URL 内容无关。
  # oracle：空/仅换行 token 在真实钩子 strip 语义下判禁用（python 同源复核）。
  # 命令替换会剥掉全部尾随换行——$(printf '\n') 得到的是空串不是 LF
  #（首轮跑 19e 实测踩中：plain-newlinetail 用例的 token 变成了纯 abc）。
  # 尾加哨兵字符再剥掉，换行才真实存在。
  LF=$(printf '\nX'); LF=${LF%X}
  s19f_fail=""
  s19f_count=0
  # 帧用例逐条调用（不能用分隔符编码用例表——URL 里就含 |，那是被测对象）。
  # $1=name $2=url $3=tok $4=oracle 模式（strip-empty=钩子必须判禁用 / strict=纯严格收紧）
  frame_case() {
    # oracle：strip-empty 模式下 token 经真实钩子 strip 同源语义必须判空，
    # 否则「空 token 被拒」的断言失去意义（不重写空白定义，直接调 python）
    if [ "$4" = "strip-empty" ]; then
      if ! printf '%s' "$3" | python3 -c 'import sys; sys.exit(0 if not sys.stdin.read().strip() else 1)'; then
        s19f_fail="$s19f_fail $1:oracle失效(token非空白)"
      fi
    fi
    FAKE_METER_URL="$2"; FAKE_METER_TOK="$3"
    run_meter_case "frame-$1" custom
    rc="$(cat "$SMKW/rc-frame-$1")"
    chat_n="$(count_arrivals 'chat/completions')"
    img_n="$(count_arrivals 'images/generations')"
    s19f_count=$((s19f_count+1))
    if [ "$rc" = "0" ]; then
      s19f_fail="$s19f_fail $1:rc=0(应非零)"
    fi
    if [ "$chat_n" != "0" ] || [ "$img_n" != "0" ]; then
      s19f_fail="$s19f_fail $1:chat=${chat_n}/img=${img_n}(应0)"
    fi
  }
  frame_case "pipe-trail"        'http://spawner:8080|'          ""            strip-empty
  frame_case "pipe-suffix"       'http://spawner:8080|anything'  ""            strip-empty
  frame_case "pipe-query"        'http://spawner:8080/?x=|'      ""            strip-empty
  frame_case "pipe-trail-lftok"  'http://spawner:8080|'          "$LF"         strip-empty
  frame_case "pipe-suffix-lftok" 'http://spawner:8080|anything'  "$LF"         strip-empty
  frame_case "octal-url"         'http://spawner:8080\174anything' ""          strip-empty
  frame_case "octal-url-lftok"   'http://spawner:8080\174anything' "$LF"       strip-empty
  frame_case "plain-emptytok"    'http://spawner:8080'           ""            strip-empty
  frame_case "plain-lftok"       'http://spawner:8080'           "$LF"         strip-empty
  frame_case "plain-newlinetail" 'http://spawner:8080'           "abc${LF}"    strict
  unset FAKE_METER_URL FAKE_METER_TOK
  if [ -z "$s19f_fail" ]; then
    ok "场景 19e：帧错位矩阵（URL 含 |、dash \\174 变体 × 空/仅换行/尾随换行 token，${s19f_count} 例）——全部非零退出且 chat/images 零到达（分隔符通道结构封闭）"
  else
    bad "场景 19e：帧错位未阻断——$s19f_fail"
  fi

  # 协议帧垃圾（评审四轮：容器 python3 缺失/输出非协议帧必须失败关闭）
  s19g_fail=""
  for gc in execfail garbage; do
    run_meter_case "$gc" "$gc"
    rc="$(cat "$SMKW/rc-$gc")"
    chat_n="$(count_arrivals 'chat/completions')"
    img_n="$(count_arrivals 'images/generations')"
    if [ "$rc" = "0" ] || [ "$chat_n" != "0" ] || [ "$img_n" != "0" ]; then
      s19g_fail="$s19g_fail ${gc}:rc=${rc}/chat=${chat_n}/img=${img_n}"
    fi
  done
  if [ -z "$s19g_fail" ]; then
    ok "场景 19f：容器取值不可解析（python3 缺失/垃圾输出）——失败关闭零到达"
  else
    bad "场景 19f：协议异常未失败关闭——$s19g_fail"
  fi

  # 合法 URL 无误拒 + 畸形 URL 拒绝（评审四轮 P3-1 对照）：
  # 生产形态与合法变体必须继续通过（误拒会破坏真实冒烟），
  # 中文/emoji host、空 host、畸形端口必须拒绝（格式白名单 ASCII 声称落实）。
  s19h_fail=""
  urlidx=0
  # 合法形态（应通过：chat=1 img=1 rc=0）
  for goodurl in \
    "http://spawner:8080" \
    "http://spawner:8080/" \
    "http://spawner:8080/budget" \
    "https://spawner:8443" \
    "http://[::1]:8080" \
    "https://u:p@[2001:db8::1]:10443/x" \
    "http://user%20name:p%40ss@spawner:8080" \
    "http://spawner:8080/%E6%97%A5" \
    ; do
    urlidx=$((urlidx+1))
    FAKE_METER_URL="$goodurl"; FAKE_METER_TOK="synthetic-budget-token"
    gname="goodurl-$urlidx"
    run_meter_case "$gname" custom
    rc="$(cat "$SMKW/rc-$gname")"
    chat_n="$(count_arrivals 'chat/completions')"
    img_n="$(count_arrivals 'images/generations')"
    if [ "$rc" != "0" ] || [ "$chat_n" != "1" ] || [ "$img_n" != "1" ]; then
      s19h_fail="$s19h_fail 误拒[${goodurl}]:rc=${rc}/chat=${chat_n}/img=${img_n}"
    fi
  done
  # 畸形形态（应拒绝：rc≠0 chat=0 img=0）——评审五轮 P3-1 词法边界一并收入：
  # base URL 带 query/fragment、host 含 |/\/%、空端口、userinfo 多 @、空标签路径
  urlidx=0
  for badurl in \
    "https://" \
    "http:///" \
    "http://例子.测试:8080" \
    "http://😀.example:8080" \
    "http://spawner:8080|anything" \
    "http://spawner:99999" \
    "http://spawner:8080#frag" \
    "http://spawner:8080?x=1" \
    "http://spawner:" \
    "http://../x" \
    "http://spawner%7Cx:8080" \
    "http://user@evil@spawner:8080" \
    ; do
    urlidx=$((urlidx+1))
    FAKE_METER_URL="$badurl"; FAKE_METER_TOK="synthetic-budget-token"
    bname="badurl-$urlidx"
    run_meter_case "$bname" custom
    rc="$(cat "$SMKW/rc-$bname")"
    chat_n="$(count_arrivals 'chat/completions')"
    img_n="$(count_arrivals 'images/generations')"
    if [ "$rc" = "0" ] || [ "$chat_n" != "0" ] || [ "$img_n" != "0" ]; then
      s19h_fail="$s19h_fail 漏放[${badurl}]:rc=${rc}/chat=${chat_n}/img=${img_n}"
    fi
  done
  unset FAKE_METER_URL FAKE_METER_TOK
  if [ -z "$s19h_fail" ]; then
    ok "场景 19g：URL 白名单对照——合法 8 形态（含生产值/IPv6/userinfo/百分号编码）无误拒，畸形 12 形态（空 host/非 ASCII/含 |/越界端口/query/fragment/空端口/host 碎片/多 @）全拒绝"
  else
    bad "场景 19g：URL 白名单对照失败——$s19h_fail"
  fi

  # stdout 污染矩阵（评审五轮 P2-1）：严格单帧协议的行为变更实证——
  # 合法前置/后置 noise 也必须拒绝（故意不容忍，闸的严格性优于兼容性）；
  # 真实非法行+后置伪造合法帧（last-wins 时代的假绿元凶）必须拒绝；
  # 多行 pretty 伪帧必须拒绝。
  s19p_fail=""
  for pcase in noise-pre noise-post forged-after lone-pretty; do
    run_meter_case "$pcase" "$pcase"
    rc="$(cat "$SMKW/rc-$pcase")"
    chat_n="$(count_arrivals 'chat/completions')"
    img_n="$(count_arrivals 'images/generations')"
    if [ "$rc" = "0" ] || [ "$chat_n" != "0" ] || [ "$img_n" != "0" ]; then
      s19p_fail="$s19p_fail ${pcase}:rc=${rc}/chat=${chat_n}/img=${img_n}(应非零/0/0)"
    fi
  done
  if [ -z "$s19p_fail" ]; then
    ok "场景 19h：stdout 污染四形态（前置/后置 noise、真实非法行+后置伪造帧、多行伪帧）——严格单帧全部失败关闭零到达"
  else
    bad "场景 19h：stdout 污染未失败关闭——$s19p_fail"
  fi

  # 取值超时（评审五轮 P2-2）：挂起不能无限阻塞——8 秒看门狗非零退出零到达。
  # 计时断言脚本自身超时生效（30 秒的假挂起若被等到自然结束会超过 20 秒）。
  s19t_fail=""
  for tcase in hang hang-after; do
    tstart=$(python3 -c 'import time; print(time.time())')
    run_meter_case "$tcase" "$tcase"
    tend=$(python3 -c 'import time; print(time.time())')
    elapsed=$(python3 -c "print(f'{$tend - $tstart:.1f}')")
    rc="$(cat "$SMKW/rc-$tcase")"
    chat_n="$(count_arrivals 'chat/completions')"
    img_n="$(count_arrivals 'images/generations')"
    quick_enough="$(python3 -c "print(1 if ($tend - $tstart) < 20 else 0)")"
    if [ "$rc" = "0" ] || [ "$chat_n" != "0" ] || [ "$img_n" != "0" ] || [ "$quick_enough" != "1" ]; then
      s19t_fail="$s19t_fail ${tcase}:rc=${rc}/chat=${chat_n}/img=${img_n}/耗时${elapsed}s"
    fi
  done
  if [ -z "$s19t_fail" ]; then
    ok "场景 19i：取值挂起（输出前/输出合法帧后）——8 秒看门狗超时非零退出零到达，不无限阻塞"
  else
    bad "场景 19i：挂起未被看门狗阻断——$s19t_fail"
  fi

  # 对照组：计量齐全时探针正常发出（证明观测链本身能抓到请求——否则零到达
  # 断言可能是「观测根本没接通」的假阴性）
  run_meter_case "ok" "ok"
  rc="$(cat "$SMKW/rc-ok")"
  chat_n="$(count_arrivals 'chat/completions')"
  img_n="$(count_arrivals 'images/generations')"
  if [ "$chat_n" = "1" ] && [ "$img_n" = "1" ] && [ "$rc" = "0" ]; then
    ok "场景 19b：对照组计量齐全——chat/images 各到达一次且 rc=0（观测链真实有效，零到达断言可信）"
  else
    bad "场景 19b：对照组观测不符（rc=$rc chat=$chat_n img=$img_n）——零到达断言不可信，$(tail -3 "$SMKW/out-ok.log")"
  fi

  # 对照组附证：齐全时 key 生成与吊销配平（finally 吊销语义在场）
  gen_n="$(count_arrivals 'key/generate')"
  del_n="$(count_arrivals 'key/delete')"
  if [ "$gen_n" -gt 0 ] && [ "$gen_n" = "$del_n" ]; then
    ok "场景 19c：key 签发/吊销配平（${gen_n}=${del_n}，finally 吊销无孤儿）"
  else
    bad "场景 19c：key 签发=${gen_n} 吊销=${del_n}——存在孤儿临时密钥"
  fi

  # wait 收尸：只 kill 不 wait 会让 bash 在脚本退出时打印 Terminated 噪音行
  kill "$OBS_PID" 2>/dev/null
  wait "$OBS_PID" 2>/dev/null || true
fi

# ── 场景 21：手工必填键缺失——前置明确失败（2026-12-22 staging 排练发现 #7）──
# .env 拿掉 SELFTEST_MANUAL_SECRET（mock compose 里它是 :? 必填且 deploy.sh
# 不自动生成）——前置扫描必须点名缺项并给出可操作提示，不备份、不部署、不写日志。
echo
echo "── 场景 21：手工必填键缺失（灾难恢复/新机路径）"
sed -i '' '/^SELFTEST_MANUAL_SECRET=/d' "$CLOUD/.env" 2>/dev/null \
  || sed -i '/^SELFTEST_MANUAL_SECRET=/d' "$CLOUD/.env"
log_lines_before="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
run_release MM STUB_DEPLOY_SLEEP=0.3
log_lines_after="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
if [ "$(rc_of MM)" = "1" ] \
   && grep -q "缺 SELFTEST_MANUAL_SECRET" "$WORK/out-MM.log" \
   && grep -q ".env.example" "$WORK/out-MM.log" \
   && grep -q "手工必填" "$WORK/out-MM.log" \
   && [ "$log_lines_before" = "$log_lines_after" ] \
   && ! grep -q "yx-backup" "$WORK/out-MM.log" 2>/dev/null; then
  ok "场景 21：手工必填键缺失——前置点名缺项+可操作提示（对照 .env.example），零副作用中止"
else
  bad "场景 21：rc=$(rc_of MM) 日志行 ${log_lines_before}→${log_lines_after}——$(tail -6 "$WORK/out-MM.log")"
fi
# 恢复基线 .env（后续场景继续用）
printf 'SELFTEST_MANUAL_SECRET=x\n' >> "$CLOUD/.env"

# ── 场景 22：自动生成令牌缺失——临时占位渲染校验，不阻断（发现 #7 正例）─────
# 基线 .env 从来就没有四个 AUTOGEN 令牌——此前全部 happy-path 场景已在
# 走占位路径；这里显式断言占位语义，列表驱动覆盖全部 4 个令牌（评审 P3-7，
# 不只测 YX_PLATFORM_CONFIG_TOKEN）：日志提示逐个点名、.env 本体零改动、
# 占位值不出现在发布日志。
echo
echo "── 场景 22：自动生成令牌缺失——临时占位补位渲染（不写 .env）"
AUTOGEN_TOKEN_LIST="YX_PLATFORM_CONFIG_TOKEN YX_RADAR_INTERNAL_TOKEN YX_BROWSER_TOKEN YX_BROWSER_PROXY_TOKEN YX_BROWSER_PROOF_KEY"
env_before="$(shasum -a 256 "$CLOUD/.env" 2>/dev/null | cut -d' ' -f1 || sha256sum "$CLOUD/.env" | cut -d' ' -f1)"
run_release PH STUB_DEPLOY_SLEEP=0.3
env_after="$(shasum -a 256 "$CLOUD/.env" 2>/dev/null | cut -d' ' -f1 || sha256sum "$CLOUD/.env" | cut -d' ' -f1)"
missing_token=""
for token in $AUTOGEN_TOKEN_LIST; do
  grep -q "$token" "$WORK/out-PH.log" || missing_token="$missing_token $token"
done
if [ "$(rc_of PH)" = "0" ] \
   && grep -q "自动生成令牌缺失" "$WORK/out-PH.log" \
   && [ -z "$missing_token" ] \
   && grep -q "compose config 渲染通过" "$WORK/out-PH.log" \
   && [ "$env_before" = "$env_after" ]; then
  ok "场景 22：全部 AUTOGEN 令牌缺失不阻断——日志逐个点名、占位渲染通过、发布成功、.env 本体零改动（前置零副作用语义保持）"
else
  bad "场景 22：rc=$(rc_of PH) env变化=$([ "$env_before" = "$env_after" ] && echo 无 || echo 有) 日志未点名:${missing_token:-无}——$(tail -5 "$WORK/out-PH.log")"
fi
if grep -q "deadbeefdeadbeef" "$LOG" 2>/dev/null; then
  bad "场景 22b：占位值泄露进发布日志"
else
  ok "场景 22b：占位值不进发布日志"
fi

# ── 场景 23-25：runsc 运行环境检查集成（staging 排练发现 #10 端到端）────────
# 不跳过环境检查（不设 YX_RELEASE_SKIP_ENV_CHECK），用桩把 macOS 自测机伪装成
# Linux+root：uname/id 桩 + docker info 桩（三种模式）。lib-selftest 已覆盖
# SIGPIPE 竞态单元行为；这里验证 release.sh 的接线：daemon 故障与「无 runsc」
# 分开报错、runsc 在场时环境检查通过。
echo
echo "── 场景 23-25：runsc 运行环境检查（端到端接线）"
mkdir -p "$WORK/stubbin-env"
cat > "$WORK/stubbin-env/docker" <<'EOF'
#!/usr/bin/env bash
# docker 桩（运行环境检查场景）：info 按 STUB_DOCKER_INFO_MODE 出三种形态；
# compose 子命令全放行（这些场景在 compose 渲染之前就该出结论，到不了）。
if [ "$1" = "info" ]; then
  case "${STUB_DOCKER_INFO_MODE:-runsc-ok}" in
    runsc-ok)
      printf 'Client:\nServer:\n Runtimes: io.containerd.runc.v2 runc runsc\n'
      ;;
    no-runsc)
      printf 'Client:\nServer:\n Runtimes: io.containerd.runc.v2 runc\n'
      ;;
    daemon-down)
      printf 'ERROR: Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\n' >&2
      exit 1
      ;;
  esac
  exit 0
fi
if [ "$1" = "compose" ]; then
  exit 0
fi
echo "stub docker(env): unsupported command $*" >&2
exit 1
EOF
cat > "$WORK/stubbin-env/uname" <<'EOF'
#!/usr/bin/env bash
[ "$1" = "-s" ] && { printf 'Linux\n'; exit 0; }
# 其余参数透传真实 uname（build-provenance 会调 uname -m）——/bin/uname 只在
# Linux 存在，macOS 在 /usr/bin/uname。
for real in /usr/bin/uname /bin/uname; do
  [ -x "$real" ] && exec "$real" "$@"
done
echo "stub uname: real uname not found" >&2
exit 1
EOF
cat > "$WORK/stubbin-env/id" <<'EOF'
#!/usr/bin/env bash
[ "$1" = "-u" ] && { printf '0\n'; exit 0; }
for real in /usr/bin/id /bin/id; do
  [ -x "$real" ] && exec "$real" "$@"
done
echo "stub id: real id not found" >&2
exit 1
EOF
chmod +x "$WORK/stubbin-env/docker" "$WORK/stubbin-env/uname" "$WORK/stubbin-env/id"

run_release_envcheck() {
  local name="$1"; shift
  (
    cd "$CLOUD" || exit 99
    env -i PATH="$WORK/stubbin-env:$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
      YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
      YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
      YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
      YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-$name" \
      YX_OPERATOR="selftest-op" \
      STUB_DEPLOY_SLEEP=0.3 \
      "$@" \
      bash release.sh >"$WORK/out-$name.log" 2>&1
    echo $? > "$WORK/rc-$name"
  )
}

run_release_envcheck EC1 STUB_DOCKER_INFO_MODE=runsc-ok
if [ "$(rc_of EC1)" = "0" ] && grep -q "运行环境检查通过" "$WORK/out-EC1.log"; then
  ok "场景 23：runsc 在场（capture-first 新路径）——运行环境检查通过，发布成功"
else
  bad "场景 23：rc=$(rc_of EC1)——$(tail -5 "$WORK/out-EC1.log")"
fi

log_lines_before="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
run_release_envcheck EC2 STUB_DOCKER_INFO_MODE=daemon-down
log_lines_after="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
if [ "$(rc_of EC2)" = "1" ] \
   && grep -q "守护进程不可达" "$WORK/out-EC2.log" \
   && grep -q "Cannot connect to the Docker daemon" "$WORK/out-EC2.log" \
   && ! grep -q "runsc 未注册" "$WORK/out-EC2.log" \
   && [ "$log_lines_before" = "$log_lines_after" ]; then
  ok "场景 24（负控）：daemon 不可达——报「守护进程不可达」+ stderr 诊断保留，绝不误报「runsc 未注册」（发现 #10 核心诉求）"
else
  bad "场景 24：rc=$(rc_of EC2)——$(tail -5 "$WORK/out-EC2.log")"
fi

run_release_envcheck EC3 STUB_DOCKER_INFO_MODE=no-runsc
if [ "$(rc_of EC3)" = "1" ] \
   && grep -q "runsc 未注册" "$WORK/out-EC3.log" \
   && ! grep -q "守护进程不可达" "$WORK/out-EC3.log"; then
  ok "场景 25（负控）：docker 正常但无 runsc——报「runsc 未注册」，与 daemon 故障正确区分"
else
  bad "场景 25：rc=$(rc_of EC3)——$(tail -5 "$WORK/out-EC3.log")"
fi

# ── 汇总 ─────────────────────────────────────────────────────────────────
echo
total_lines="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
echo "发布日志累计 $total_lines 条记录（全部含提交号与操作人）"
if [ "$FAIL" -gt 0 ]; then
  echo "release-selftest：$FAIL 项失败（$PASS 项通过）" >&2
  exit 1
fi
echo "release-selftest：全部通过（$PASS 项；并发互斥 + 日志追加两条验收标准已演示）"
exit 0
