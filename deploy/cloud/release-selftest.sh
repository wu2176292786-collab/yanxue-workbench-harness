#!/usr/bin/env bash
# release-selftest.sh —— release.sh 的离线自测（工作包 1-2 验收证据）。
#
#   bash deploy/cloud/release-selftest.sh
#
# 不连生产、不构建镜像、不产生任何费用。在临时目录里造一个 mock 仓库副本
#（真实 git 仓库 + 本地裸仓库当 origin），用 release.sh 的真实代码跑完整
# 发布流程；外部依赖（deploy.sh / backup.sh / smoke.sh / docker）用桩替代——
# 被测的是 release.sh 的编排逻辑：前置检查顺序、锁的互斥与崩溃恢复、备份
# 门禁语义、发布日志追加。
#
# 覆盖场景：
#   1. happy path：完整发布成功，日志新增一条含提交号/镜像标签/操作人/结果；
#   2. 并发互斥（验收标准）：两个发布同时执行，后一个被明确拒绝（退出码 3）；
#   3. 锁日志零密钥：锁文件与发布日志都不含 .env 里的密钥值；
#   4. deploy 失败：结果 failed、备注含原因、锁释放、日志如实记录；
#   5. 冒烟失败：部署成功但冒烟 FAIL → 整体 failed；
#   6. 备份失败（exit 1）→ 发布中止，deploy 根本不执行；
#   7. 备份 exit 3（未配置异地）→ 警告放行，日志如实记 ok-no-offsite；
#   8. 崩溃恢复：kill -9 杀掉持锁主进程后，仍在运行的部署子进程继续持有锁
#   9. 锁文件陈旧内容不影响持锁判定（flock 语义在 fd 不在文件内容）；
#  10. 双人闸门口径竞抢：两个发布同一时刻放行，恰好一个成功一个被拒；
#  11. 前置门禁：脏工作树（非豁免文件）时发布在前置检查被拒，不写日志。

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
cp "$HERE/release.sh" "$HERE/build-provenance.sh" "$WORK/base/deploy/cloud/"
cp "$HERE/seeds/verify.sh" "$WORK/base/deploy/cloud/seeds/"

# 种子：一份自造的小文件 + 对应清单（真实 verify.sh + 真实 sha256 逻辑）
mkdir -p "$WORK/base/study-mock/seeds"
echo "selftest-seed-content" > "$WORK/base/study-mock/seeds/tiny.bin"
seed_hash="$(shasum -a 256 "$WORK/base/study-mock/seeds/tiny.bin" 2>/dev/null | cut -d' ' -f1 || sha256sum "$WORK/base/study-mock/seeds/tiny.bin" | cut -d' ' -f1)"
printf '%s  study-mock/seeds/tiny.bin\n' "$seed_hash" > "$WORK/base/deploy/cloud/seeds/manifest.txt"

# mock compose：单服务，只校验镜像插值链能渲染（生产 compose 的变量覆盖校验
# 是 scripts/check-compose.mjs 的职责，不在此重复）
cat > "$WORK/base/deploy/cloud/docker-compose.yml" <<'EOF'
services:
  probe:
    image: ${YX_SPAWNER_IMAGE:?need manifest}
EOF

# mock .env：含一个假密钥，用于验证密钥不泄露到锁文件与发布日志
FAKE_SECRET="sk-selftest-deadbeefcafef00d"
cat > "$WORK/base/deploy/cloud/.env" <<EOF
LITELLM_MASTER_KEY=$FAKE_SECRET
YX_SPAWNER_PG_PASSWORD=x
EOF

mkdir -p "$WORK/base/deploy/cloud/a5-vkey-placeholder"
git -C "$WORK/base" add -A
git -C "$WORK/base" commit -qm "selftest base"
git clone -q --bare "$WORK/base" "$WORK/origin.git"
git clone -q "$WORK/origin.git" "$WORK/repo"
git -C "$WORK/repo" config user.email selftest@example.invalid
git -C "$WORK/repo" config user.name selftest
REPO="$WORK/repo"
CLOUD="$REPO/deploy/cloud"
HEAD_SHA="$(git -C "$REPO" rev-parse HEAD)"
SHORT8="$(git -C "$REPO" rev-parse --short=8 HEAD)"

# ── 桩：deploy.sh / backup.sh / smoke.sh / docker ─────────────────────────
mkdir -p "$WORK/stubs"
cat > "$WORK/stubs/deploy.sh" <<'EOF'
#!/usr/bin/env bash
# deploy.sh 桩：只模拟耗时与成败，不构建不部署
# STUB_DEPLOY_GATE 指向控制文件时先等闸门出现打开（并发竞态同步用）
if [ -n "${STUB_DEPLOY_GATE:-}" ]; then
  n=0; while [ ! -f "${STUB_DEPLOY_GATE}" ] && [ "$n" -lt 200 ]; do sleep 0.1; n=$((n+1)); done
fi
sleep "${STUB_DEPLOY_SLEEP:-0.5}" 2>/dev/null || sleep 1
echo "[deploy] stub deploy 完成（yx-* 标签由门禁决定）"
exit "${STUB_DEPLOY_RC:-0}"
EOF
cat > "$WORK/stubs/backup.sh" <<'EOF'
#!/usr/bin/env bash
# backup.sh 桩：pg_dump 关键字占位（release.sh 前置检查 grep 它）
set -uo pipefail
out="${YX_BACKUP_OUTPUT_ROOT:?}"
ts="$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$out/$ts" || exit 1
echo stub-manifest > "$out/$ts/manifest.json"
echo "[yx-backup] 备份完成: ${out}/${ts}（stub）"
exit "${STUB_BACKUP_RC:-0}"
EOF
cat > "$WORK/stubs/smoke.sh" <<'EOF'
#!/usr/bin/env bash
echo "SMOKE PASS (stub)"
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

# B 在 A 持锁期间启动——必须被明确拒绝
run_release B STUB_DEPLOY_SLEEP=0.5
if [ "$(rc_of B)" = "3" ] && grep -q "另一个发布正在进行" "$WORK/out-B.log"; then
  ok "场景 2（验收标准）：B 被明确拒绝——退出码 3 + 持有者信息（$(grep '另一个发布' "$WORK/out-B.log" | head -c 120)…）"
else
  bad "场景 2：B 未被正确拒绝（rc=$(rc_of B)）——$(tail -4 "$WORK/out-B.log")"
fi
# B 被拒绝时不应写日志（没拿到锁的执行不是一次发布）
if [ -f "$REPO/docs/ops/release-log.md" ]; then
  bad "场景 2b：B 未持锁却写了发布日志"
else
  ok "场景 2b：B 被拒不写日志（锁都拿不到，不算一次发布执行）"
fi

# 等 A 完成
wait "$A_BG" 2>/dev/null
if [ -f "$WORK/rc-A" ] && [ "$(cat "$WORK/rc-A")" = "0" ]; then
  ok "场景 1a：A 完整发布成功（退出码 0）"
else
  bad "场景 1a：A 未成功（rc=$(cat "$WORK/rc-A" 2>/dev/null || echo '?')）——$(tail -6 "$WORK/out-A.log")"
fi

# 验收标准：发布后日志多一条含提交号、镜像标签、操作人的记录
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
  if [ -z "$missing" ] && [ "$line_count" = "1" ]; then
    ok "场景 1b（验收标准）：日志新增一条完整记录——提交/镜像/操作人/备份/冒烟/结果齐全"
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
before_count="$(grep -c '^- ' "$LOG" 2>/dev/null || echo 0)"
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

# ── 场景 8：崩溃恢复（kill -9 主进程 → 部署子进程继续持锁 → 子进程退出后自动释放）─
echo
echo "── 场景 8：持锁主进程被 kill -9"
(
  cd "$CLOUD" || exit 99
  env -i PATH="$TEST_PATH" HOME="$HOME" USER="$(id -un)" \
    YX_RELEASE_DEPLOY_SCRIPT="$WORK/stubs/deploy.sh" \
    YX_RELEASE_BACKUP_SCRIPT="$WORK/stubs/backup.sh" \
    YX_RELEASE_SMOKE_SCRIPT="$WORK/stubs/smoke.sh" \
    YX_RELEASE_BACKUP_OUTPUT_ROOT="$WORK/backups-H" \
    STUB_DEPLOY_SLEEP=6 \
    bash release.sh >/dev/null 2>&1
) &
H_BG=$!
# 等锁被持有且部署已开始（锁文件里有持锁者 pid，且备份已产出说明进入 deploy 阶段）
tries=0
while ! grep -q '^pid=[0-9]' "$CLOUD/.release-lock" 2>/dev/null && [ "$tries" -lt 60 ]; do
  sleep 0.25; tries=$((tries + 1))
done
holder_pid="$(sed -n 's/^pid=//p' "$CLOUD/.release-lock" 2>/dev/null | head -1)"
case "$holder_pid" in ''|*[!0-9]*)
  bad "场景 8 前置：没等到持锁者 pid（锁文件内容：$(cat "$CLOUD/.release-lock" 2>/dev/null | tr '\n' ' ')）"
  ;;
*)
  # 等到 deploy 阶段开始（备份产物目录出现）再杀——否则杀在备份阶段，语义不同
  tries=0
  while [ -z "$(ls "$WORK/backups-H" 2>/dev/null)" ] && [ "$tries" -lt 60 ]; do
    sleep 0.25; tries=$((tries + 1))
  done
  kill -9 "$holder_pid" 2>/dev/null
  kill -9 "$H_BG" 2>/dev/null
  wait "$H_BG" 2>/dev/null
  sleep 0.3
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
