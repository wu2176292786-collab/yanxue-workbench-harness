#!/usr/bin/env bash
# selftest.sh — 「备份 → 恢复校验」闭环的本地演示与回归测试
#
# 全部使用合成数据，不含任何真实密钥，不连接生产、不产生费用。
# 覆盖（对应评审修复点）：
#   A. 正向闭环：compose 真实命名形态（yx-cloud_ 前缀 + compose 项目 label）
#      的卷 + 租户 label 卷自动发现 → 备份 → 恢复校验全通过；
#   B. 产物权限断言（目录 700 / 文件 600）；
#   C. 异地路径：配置本地 rsync 目标 → 异地副本含 manifest+SHA256SUMS →
#      对异地副本直接跑 restore-verify 必须通过（阻断 1 回归）；
#   D. 未配置异地目标：退出码 3 + 如实警告 + manifest not_configured；
#   E. 声明卷缺失：备份必失败（exit 1，阻断 2 语义回归）；
#   F. 数据库失败：failedItems 记录 db:<label>，verify 对该产物必失败（阻断 3 回归）；
#   G. partial_warnings / 空 databases 的 manifest：verify 必失败（阻断 3 回归）;
#   H. 单字节翻转篡改被拒；counts 伪造 + 校验和伪造仍被行数比对拦下；
#   I. 匿名卷零残留：verify 前后 64 位 hash 匿名卷数量不变（阻断 4 回归）；
#   J. 日志零密钥泄露；保留清理行为；
#   K. 含符号链接的合法卷 verify 通过（R2-5 回归）；
#   L. /etc/yx 缺失：备份硬失败 exit 1 + verify 拒绝；显式 ALLOW_MISSING=1
#      走 partial_warnings（exit 4）且 verify 不给绿灯（R2-4 回归）；
#   M. 活跃写入卷：file changed 归警告路径——exit 4 + 归档保留 +
#      volumesReadWarnings 明细 + 异地上传不阻断 + verify exit 4（R2-2/R2-3 回归）；
#   N. partial_warnings 产物 verify 必 exit 4（不给绿灯，R2-3 回归）；
#   O. 含 socket 的卷：socket 不产成员，backup 警告路径 + verify 干净 exit 4
#      （R3-3 回归）；
#   P. 活跃删除卷：File removed（GNU tar 大写 F 实测输出）归警告路径——
#      exit 4 + 上传不阻断 + verify exit 4（R3-2 回归）；
#   Q. gzip 截断负例（ulimit -f 文件大小限制）：坏归档绝不进入 ok/上传
#      路径——backup 硬失败 + failedItems + 产物/异地均无坏归档（R3-1 回归）。
#
# 安全闸：selftest 创建/删除的卷全部打 yx-selftest=owned 标记；同名卷已存在
# 且无标记（疑似真实数据卷）时拒绝运行，绝不为测试删除来路不明的卷。
#
# 用法: bash selftest.sh [--keep]     # --keep 保留演示目录供人工查看
#
# shellcheck shell=bash
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
KEEP=0
[ "${1:-}" = "--keep" ] && KEEP=1

log() { printf '[selftest] %s\n' "$*"; }
fail() { printf '[selftest FAIL] %s\n' "$*" >&2; FAILURES=$((FAILURES + 1)); }
FAILURES=0

missing=""
for c in docker python3 jq rsync; do
  command -v "$c" >/dev/null 2>&1 || missing="$missing $c"
done
[ -n "$missing" ] && { echo "缺少依赖:$missing" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker 守护进程不可达" >&2; exit 2; }

PG_IMAGE=${YX_SELFTEST_PG_IMAGE:-postgres:17-bookworm}
if ! docker image inspect "$PG_IMAGE" >/dev/null 2>&1; then
  log "本地没有 $PG_IMAGE，尝试拉取..."
  docker pull "$PG_IMAGE" >/dev/null 2>&1 || { echo "无法拉取 $PG_IMAGE" >&2; exit 2; }
fi

WORK=$(mktemp -d /tmp/yx-backup-selftest.XXXXXX)
chmod 700 "$WORK"
RUN="yx-bksf-$(python3 -c 'import secrets; print(secrets.token_hex(3))')"
PG1="$RUN-pg1"
PG2="$RUN-pg2"
TENANT_VOL="$RUN-tenantvol"

# 合成 compose 项目卷：真实命名形态 = yx-cloud_<逻辑名> + compose 项目 label。
# 清单对齐 prod-snapshot/2026-12-21 的生产原样 compose（9 个卷）——
# handbook-registry/store 在主干 base compose 里但对应服务从未部署，
# 不属于生产形态，这正是默认清单语义（可选而非核心）的回归测试前提。
COMPOSE_VOLS="spawner-pgdata litellm-pgdata image-quota-redis study-data web-proxy-log press-spool browser-log photo-deck-data caddy-data"

TMP_PG_PW=$(python3 -c 'import secrets; print(secrets.token_hex(16))')

# 安全闸：selftest 创建/删除的卷全部打 yx-selftest=owned 标记；运行前若同名
# 卷已存在且没有这个标记（说明是别人的真实卷——比如本机恰好也叫 yx-cloud_*），
# 拒绝运行，绝不为了测试删除来路不明的卷（2026-12-21 三轮复审低风险项）。
for v in $COMPOSE_VOLS; do
  if docker volume inspect "yx-cloud_$v" >/dev/null 2>&1; then
    docker volume inspect -f '{{index .Labels "yx-selftest"}}' "yx-cloud_$v" 2>/dev/null | grep -q '^owned$' \
      || { echo "拒绝运行: 卷 yx-cloud_$v 已存在且非本测试创建（无 yx-selftest=owned 标记）——疑似真实数据卷" >&2; exit 2; }
  fi
done
for v in yx-cloud_a5-paid-receipts "$TENANT_VOL"; do
  if docker volume inspect "$v" >/dev/null 2>&1; then
    docker volume inspect -f '{{index .Labels "yx-selftest"}}' "$v" 2>/dev/null | grep -q '^owned$' \
      || { echo "拒绝运行: 卷 $v 已存在且非本测试创建" >&2; exit 2; }
  fi
done

anon_volume_count() {
  docker volume ls -q 2>/dev/null | grep -cE '^[0-9a-f]{64}$' || true
}

cleanup() {
  docker rm -f -v "$PG1" "$PG2" >/dev/null 2>&1
  docker volume rm "$TENANT_VOL" yx-cloud_a5-paid-receipts >/dev/null 2>&1
  for v in $COMPOSE_VOLS; do docker volume rm "yx-cloud_$v" >/dev/null 2>&1; done
  [ "$KEEP" = 1 ] || rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

log "演示目录: $WORK（合成数据，无任何真实密钥）"

# ── 1. 临时数据库 ───────────────────────────────────────────────────────
for pg in "$PG1" "$PG2"; do
  docker run -d --pull=never --name "$pg" -e "POSTGRES_PASSWORD=$TMP_PG_PW" "$PG_IMAGE" >/dev/null
done
unset TMP_PG_PW
ready=0
for i in $(seq 1 30); do
  if docker exec "$PG1" pg_isready -U postgres >/dev/null 2>&1 && \
     docker exec "$PG2" pg_isready -U postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
[ "$ready" = 1 ] || { echo "临时数据库 60 秒内未就绪" >&2; exit 2; }

docker exec -i "$PG1" psql -U postgres >/dev/null <<'SQL'
CREATE TABLE users (id serial primary key, username text);
INSERT INTO users (username) VALUES ('synthetic-alice'), ('synthetic-bob'), ('synthetic-carol');
CREATE TABLE invites (code text);
INSERT INTO invites VALUES ('SYNTH-0001');
SQL
docker exec -i "$PG2" psql -U postgres >/dev/null <<'SQL'
CREATE TABLE "LiteLLM_VerificationToken" (token text, spend numeric);
INSERT INTO "LiteLLM_VerificationToken" SELECT 'synthetic-key-' || g, 0 FROM generate_series(1,5) g;
CREATE TABLE "LiteLLM_SpendLogs" (id serial primary key);
INSERT INTO "LiteLLM_SpendLogs" DEFAULT VALUES;
SQL
log "临时数据库就绪（合成数据）"

# ── 2. 合成卷（compose 真实形态 + 租户 label 卷 + /etc/yx）───────────────
for v in $COMPOSE_VOLS; do
  docker volume create --label "com.docker.compose.project=yx-cloud" \
    --label "com.docker.compose.volume=$v" --label "yx-selftest=owned" "yx-cloud_$v" >/dev/null
  docker run --rm -v "yx-cloud_$v:/vol" --entrypoint sh "$PG_IMAGE" -c \
    'printf synthetic > /vol/content-file' >/dev/null
done
# 可选卷（pilot 形态）也建出来——验证 ? 声明在存在时被正常备份
docker volume create --label "com.docker.compose.project=yx-cloud" \
  --label "com.docker.compose.volume=a5-paid-receipts" --label "yx-selftest=owned" "yx-cloud_a5-paid-receipts" >/dev/null
docker run --rm -v "yx-cloud_a5-paid-receipts:/vol" --entrypoint sh "$PG_IMAGE" -c \
  'printf synthetic > /vol/receipt' >/dev/null

# 租户 label 卷（不写进任何清单，验证自动发现）
docker volume create --label yx.spawner.managed=true --label yx-selftest=owned "$TENANT_VOL" >/dev/null
docker run --rm -v "$TENANT_VOL:/vol" --entrypoint sh "$PG_IMAGE" -c \
  'mkdir -p /vol/dsh-home/run && printf synthetic > /vol/dsh-home/run/launch-token && printf synthetic > /vol/README' >/dev/null

ETCDIR="$WORK/fake-etc-yx"
mkdir -p "$ETCDIR/agent-config"
printf 'synthetic-not-a-real-key\n' > "$ETCDIR/provider-upstream.env"
printf '{}\n' > "$ETCDIR/agent-config/catalog.json"
chmod 600 "$ETCDIR/provider-upstream.env"
log "合成卷与密钥目录就绪（compose 真实命名形态 yx-cloud_*）"

# 注意：YX_BACKUP_VOLUMES 全程不设——走脚本内置默认清单（yx-cloud_ 前缀），
# 这正是阻断 2 的回归测试（验证默认安装在真实命名形态下不漏备）。

ANON_BEFORE=$(anon_volume_count)

# ── A/C. 正向闭环 + 异地路径 ────────────────────────────────────────────
# PR #31 评审 P2-2 回归嵌桩：decoy 配置文件把 YX_BACKUP_OUTPUT_ROOT 指向
# 诱饵目录。文档化优先级「命令行 > 环境变量 > 配置文件」要求环境变量赢——
# 修复前配置文件经 source 覆盖环境变量，产物会落进诱饵目录。
mkdir -p "$WORK/decoy-root"
printf 'YX_BACKUP_OUTPUT_ROOT=%s\n' "$WORK/decoy-root" > "$WORK/decoy.conf"
chmod 600 "$WORK/decoy.conf"
REMOTE_DIR="$WORK/offsite-target"
mkdir -p "$REMOTE_DIR"
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="$REMOTE_DIR" \
    bash "$HERE/backup.sh" --config "$WORK/decoy.conf" --no-prune > "$WORK/backup.log" 2> "$WORK/backup.err"
rc=$?
if [ "$rc" != "0" ]; then
  fail "配置异地目标后备份应全部成功（exit 0），实际 $rc"
  sed 's/^/  backup-err: /' "$WORK/backup.err" | head -8 >&2
else
  log "备份完成，exit 0（异地已配置）"
fi

DEST=$(ls -d "$WORK/backups"/2*/ 2>/dev/null | head -1)
[ -n "$DEST" ] || { fail "没有找到产物目录"; echo "selftest 失败" >&2; exit 1; }
DEST=${DEST%/}
log "产物目录: $DEST"
# 优先级回归断言：产物必须在环境变量指定的根，诱饵目录必须空空如也
if [ -n "$(ls -A "$WORK/decoy-root" 2>/dev/null)" ]; then
  fail "配置优先级回归：配置文件覆盖了环境变量——产物落进 decoy-root（PR #31 P2-2 回潮）"
else
  log "优先级回归通过：环境变量压过配置文件（产物未落诱饵目录）"
fi

# A1. 产物齐全 + compose 形态卷全部备份
for f in pg-spawner.dump pg-litellm.dump pg-spawner.counts.txt pg-litellm.counts.txt \
         etc-yx.tar.gz manifest.json SHA256SUMS; do
  [ -f "$DEST/$f" ] || fail "产物缺少: $f"
done
for v in $COMPOSE_VOLS a5-paid-receipts; do
  [ -f "$DEST/vol-yx-cloud_$v.tar.gz" ] || fail "产物缺少 compose 卷归档: vol-yx-cloud_$v.tar.gz"
done
# handbook-registry/store 从未部署（生产快照形态）——产物里不该有它们的归档
[ ! -f "$DEST/vol-yx-cloud_handbook-registry.tar.gz" ] || fail "未部署的 handbook-registry 不该有归档"
[ -f "$DEST/vol-$TENANT_VOL.tar.gz" ] || fail "产物缺少租户 label 卷归档"
log "产物齐全：compose 形态卷 + 租户 label 卷 + 数据库 + etc-yx 全部在列"

# A2. manifest 状态（生产快照 9 卷形态下必须全绿：optional 缺席不算缺失）
[ "$(jq -r '.overallStatus' "$DEST/manifest.json")" = "ok" ] || fail "overallStatus 应为 ok，实际: $(jq -r '.overallStatus' "$DEST/manifest.json")"
[ "$(jq '.volumes | length' "$DEST/manifest.json")" -ge 11 ] || fail "manifest 卷条目少于 11"
[ "$(jq -r '.offsite.status' "$DEST/manifest.json")" = "uploaded" ] || fail "manifest offsite.status 应为 uploaded"
[ "$(jq '.volumesMissing | length' "$DEST/manifest.json")" = "0" ] || fail "生产形态下 volumesMissing 应为空，实际: $(jq -c '.volumesMissing' "$DEST/manifest.json")"
jq -e '.volumesOptionalAbsent | index("yx-cloud_handbook-registry")' "$DEST/manifest.json" >/dev/null 2>&1 || fail "volumesOptionalAbsent 应记录未部署的 handbook-registry"
jq -e '.volumesOptionalAbsent | index("yx-cloud_handbook-keys")' "$DEST/manifest.json" >/dev/null 2>&1 || fail "volumesOptionalAbsent 应记录未部署的 handbook-keys"
jq -e '.failedItems | length == 0' "$DEST/manifest.json" >/dev/null 2>&1 || fail "生产形态下 failedItems 应为空"
log "生产快照形态断言通过：9 个核心卷 + a5/租户归档，handbook 缺席记为 optional 而非失败"

# A3/B. 权限断言
badperm=$(find "$DEST" -type f ! -perm 600 | wc -l | tr -d ' ')
[ "$badperm" = "0" ] || fail "产物中有 $badperm 个文件权限不是 0600"
dirperm=$(stat -c '%a' "$DEST" 2>/dev/null || stat -f '%Lp' "$DEST")
[ "$dirperm" = "700" ] || fail "产物目录权限应为 700，实际 $dirperm"
log "权限断言通过（目录 700 / 全部文件 600）"

# A4/J. 日志零密钥泄露
grep -q 'synthetic' "$WORK/backup.log" "$WORK/backup.err" 2>/dev/null && fail "备份日志泄露了文件内容"
grep -q 'synthetic-not-a-real-key' "$DEST/manifest.json" 2>/dev/null && fail "manifest 泄露了密钥内容"

# C. 异地副本完整性（阻断 1 回归）
TS_DIR=$(basename "$DEST")
RDIR="$REMOTE_DIR/$TS_DIR"
[ -f "$RDIR/manifest.json" ] || fail "异地副本缺少 manifest.json（阻断 1 未修复）"
[ -f "$RDIR/SHA256SUMS" ] || fail "异地副本缺少 SHA256SUMS"
[ "$(jq -r '.offsite.status' "$RDIR/manifest.json" 2>/dev/null)" = "uploaded" ] || fail "异地副本 manifest 的 offsite.status 应为终态 uploaded，实际: $(jq -r '.offsite.status' "$RDIR/manifest.json" 2>/dev/null)"
if bash "$HERE/restore-verify.sh" "$RDIR" --pg-image "$PG_IMAGE" > "$WORK/verify-remote.log" 2>&1; then
  log "异地副本可直接通过恢复校验（阻断 1 修复实证）"
else
  fail "异地副本恢复校验失败（阻断 1 未修复）"
  sed 's/^/  verify-remote: /' "$WORK/verify-remote.log" | tail -5 >&2
fi

# A5. 本地副本恢复校验
if bash "$HERE/restore-verify.sh" "$DEST" --pg-image "$PG_IMAGE" > "$WORK/verify.log" 2>&1; then
  log "恢复校验通过（行数比对一致）"
else
  fail "恢复校验应通过，实际失败"
  sed 's/^/  verify: /' "$WORK/verify.log" | tail -6 >&2
fi
grep -q '行数与备份时刻全部一致' "$WORK/verify.log" || fail "恢复校验日志缺少行数一致性结论"
grep -q '^public.users|3$' "$DEST/pg-spawner.counts.txt" || fail "spawner 库行数清单缺少 public.users|3"
grep -q '^public.LiteLLM_VerificationToken|5$' "$DEST/pg-litellm.counts.txt" || fail "litellm 库行数清单缺少 VerificationToken|5"

# I. 匿名卷零残留（阻断 4 回归）
ANON_AFTER=$(anon_volume_count)
if [ "$ANON_AFTER" != "$ANON_BEFORE" ]; then
  fail "verify 后匿名卷数量变化: $ANON_BEFORE → $ANON_AFTER（恢复出的数据库副本残留在磁盘）"
else
  log "匿名卷零残留断言通过（verify 前后均为 $ANON_BEFORE）"
fi

# ── D. 未配置异地目标 ───────────────────────────────────────────────────
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-nc" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune > /dev/null 2> "$WORK/backup-nc.err"
rc=$?
[ "$rc" = "3" ] || fail "未配置异地目标时退出码应为 3，实际 $rc"
grep -q '未配置异地目标' "$WORK/backup-nc.err" || fail "未配置异地目标时缺少如实警告"
NC_DEST=$(ls -d "$WORK/backups-nc"/2*/ 2>/dev/null | head -1)
[ "$(jq -r '.offsite.status' "${NC_DEST%/}/manifest.json" 2>/dev/null)" = "not_configured" ] || fail "未配置异地时 manifest offsite.status 应为 not_configured"
log "未配置异地目标断言通过（exit 3 + 如实警告 + manifest 记录）"

# ── E. 声明卷缺失必失败（阻断 2 语义）──────────────────────────────────
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-mv" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_VOLUMES="yx-cloud_study-data yx-cloud-nonexistent-volume" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune > /dev/null 2> "$WORK/backup-mv.err"
rc=$?
[ "$rc" = "1" ] || fail "声明卷缺失时备份应失败（exit 1），实际 $rc"
MV_DEST=$(ls -d "$WORK/backups-mv"/2*/ 2>/dev/null | head -1)
if [ -n "$MV_DEST" ]; then
  [ "$(jq -r '.overallStatus' "${MV_DEST%/}/manifest.json" 2>/dev/null)" = "failed" ] || fail "声明卷缺失时 overallStatus 应为 failed"
  jq -e '.volumesMissing | index("yx-cloud-nonexistent-volume")' "${MV_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "volumesMissing 应记录缺失卷"
  jq -e '.failedItems | index("yx-cloud-nonexistent-volume")' "${MV_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "failedItems 应记录缺失卷"
fi
# F-verify：失败备份的产物跑 verify 必须非零（阻断 3 回归）
if [ -n "$MV_DEST" ] && bash "$HERE/restore-verify.sh" "${MV_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
  fail "失败备份（缺卷）居然通过了恢复校验（阻断 3 未修复）"
else
  log "缺失声明卷的产物被 verify 正确拒绝（exit 非零）"
fi

# ── F. 数据库失败：failedItems + verify 拒绝 ───────────────────────────
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-dbf" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:no-such-container:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune > /dev/null 2> "$WORK/backup-dbf.err"
rc=$?
[ "$rc" = "1" ] || fail "数据库容器不存在时备份应失败（exit 1），实际 $rc"
DBF_DEST=$(ls -d "$WORK/backups-dbf"/2*/ 2>/dev/null | head -1)
if [ -n "$DBF_DEST" ]; then
  jq -e '.failedItems | index("db:litellm")' "${DBF_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "failedItems 应记录 db:litellm"
  if bash "$HERE/restore-verify.sh" "${DBF_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
    fail "数据库缺失的备份居然通过了恢复校验（阻断 3 未修复）"
  else
    log "数据库失败的产物被 verify 正确拒绝（failedItems/manifest 闸生效）"
  fi
fi

# ── G. 手工构造的坏 manifest：partial_warnings 缺卷 / 空 databases ──────
cp -r "$DEST" "$WORK/badmanifest"
python3 - "$WORK/badmanifest/manifest.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m["overallStatus"] = "failed"
m["failedItems"] = ["db:litellm"]
json.dump(m, open(p, "w"), ensure_ascii=False, indent=2)
PYEOF
# 同步伪造 SHA256SUMS 中 manifest 行（否则测的是校验和而不是语义闸）
( cd "$WORK/badmanifest" && {
    grep -v ' manifest\.json$' SHA256SUMS
    sha256sum manifest.json 2>/dev/null || shasum -a 256 manifest.json
  } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/badmanifest" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
  fail "overallStatus=failed 的产物居然通过了恢复校验（阻断 3 未修复）"
else
  log "overallStatus=failed 的产物被 verify 正确拒绝（即使校验和伪造一致）"
fi

cp -r "$DEST" "$WORK/emptydb"
python3 - "$WORK/emptydb/manifest.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m["databases"] = []
json.dump(m, open(p, "w"), ensure_ascii=False, indent=2)
PYEOF
( cd "$WORK/emptydb" && {
    grep -v ' manifest\.json$' SHA256SUMS
    sha256sum manifest.json 2>/dev/null || shasum -a 256 manifest.json
  } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/emptydb" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
  fail "空 databases 的产物居然通过了恢复校验（阻断 3 未修复）"
else
  log "空 databases 的产物被 verify 正确拒绝"
fi

# ── H. 篡改检测：单字节翻转 + counts 伪造 ───────────────────────────────
cp -r "$DEST" "$WORK/tampered"
python3 - "$WORK/tampered/pg-spawner.dump" <<'PYEOF'
import sys
p = sys.argv[1]
with open(p, "r+b") as fh:
    fh.seek(200)
    b = fh.read(1)
    fh.seek(200)
    fh.write(bytes([b[0] ^ 0x01]))
PYEOF
if bash "$HERE/restore-verify.sh" "$WORK/tampered" --pg-image "$PG_IMAGE" > /dev/null 2>&1; then
  fail "单字节翻转后的产物居然通过了恢复校验"
else
  log "单字节翻转检测通过"
fi

# counts 伪造 + 校验和伪造：只有行数比对能拦
cp -r "$DEST" "$WORK/countshack"
sed -i '' 's/^public.users|3$/public.users|4/' "$WORK/countshack/pg-spawner.counts.txt" 2>/dev/null \
  || sed -i 's/^public.users|3$/public.users|4/' "$WORK/countshack/pg-spawner.counts.txt"
( cd "$WORK/countshack" && {
    grep -v ' pg-spawner\.counts\.txt$' SHA256SUMS
    sha256sum pg-spawner.counts.txt 2>/dev/null || shasum -a 256 pg-spawner.counts.txt
  } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/countshack" --pg-image "$PG_IMAGE" > /dev/null 2>&1; then
  fail "伪造 counts+伪造校验和居然通过了恢复校验（行数比对独立性丧失）"
else
  log "行数比对独立性通过（伪造 counts + 伪造校验和仍被拒绝）"
fi

# SHA256SUMS 缺行：不受检文件必须被发现
cp -r "$DEST" "$WORK/shamissing"
( cd "$WORK/shamissing" && grep -v ' etc-yx\.tar\.gz$' SHA256SUMS > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/shamissing" --pg-image "$PG_IMAGE" > /dev/null 2>&1; then
  fail "SHA256SUMS 删掉一行后居然通过了恢复校验（文件集合一致性未覆盖）"
else
  log "SHA256SUMS 文件集合一致性通过（被移出清单的文件被发现）"
fi

# ── K. 含符号链接的合法卷（R2-5 回归）───────────────────────────────────
SLVOL="$WORK/symlink-vol"
mkdir -p "$SLVOL/sub"
printf 'synthetic\n' > "$SLVOL/content-file"
printf 'synthetic\n' > "$SLVOL/sub/inner"
ln -s content-file "$SLVOL/link-file"
ln -s sub "$SLVOL/link-dir"
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-sl" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_VOLUMES="$SLVOL" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune >/dev/null 2>&1
SL_DEST=$(ls -d "$WORK/backups-sl"/2*/ 2>/dev/null | head -1)
if [ -z "$SL_DEST" ]; then
  fail "symlink 卷备份未产生产物目录"
elif bash "$HERE/restore-verify.sh" "${SL_DEST%/}" --pg-image "$PG_IMAGE" > "$WORK/verify-sl.log" 2>&1; then
  log "含 symlink 的卷恢复校验通过（链接计入成员计数，R2-5 修复实证）"
else
  fail "含 symlink 的合法卷 verify 失败（R2-5 未修复）"
  grep -i 'error\|成员' "$WORK/verify-sl.log" | head -3 >&2
fi

# ── L. /etc/yx 缺失（R2-4 回归）────────────────────────────────────────
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-noetc" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$WORK/no-such-etc-dir" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="$REMOTE_DIR" \
    bash "$HERE/backup.sh" --no-prune >/dev/null 2> "$WORK/backup-noetc.err"
rc=$?
[ "$rc" = "1" ] || fail "/etc/yx 缺失时备份应硬失败（exit 1），实际 $rc"
grep -q '密钥目录' "$WORK/backup-noetc.err" || fail "/etc/yx 缺失时缺少如实错误输出"
NE_DEST=$(ls -d "$WORK/backups-noetc"/2*/ 2>/dev/null | head -1)
if [ -n "$NE_DEST" ]; then
  [ "$(jq -r '.overallStatus' "${NE_DEST%/}/manifest.json" 2>/dev/null)" = "failed" ] || fail "etc 缺失时 overallStatus 应为 failed"
  jq -e '[.failedItems[] | select(test("etc"))] | length > 0' "${NE_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "failedItems 应记录 etc-yx 缺失"
  if bash "$HERE/restore-verify.sh" "${NE_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
    fail "缺密钥目录的备份居然通过了恢复校验（R2-4 未修复）"
  else
    log "缺 /etc/yx 的备份：backup exit 1 + verify 拒绝（R2-4 修复实证）"
  fi
fi
# 显式开关路径：ALLOW_MISSING_ETC=1 时走 partial_warnings（exit 4/3），verify 拒绿灯
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-noetc2" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$WORK/no-such-etc-dir" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_ALLOW_MISSING_ETC_YX=1 \
    YX_BACKUP_REMOTE="$REMOTE_DIR" \
    bash "$HERE/backup.sh" --no-prune >/dev/null 2>/dev/null
rc=$?
[ "$rc" = "4" ] || fail "显式允许缺 etc 时应为 exit 4（partial_warnings），实际 $rc"
NE2_DEST=$(ls -d "$WORK/backups-noetc2"/2*/ 2>/dev/null | head -1)
if [ -n "$NE2_DEST" ]; then
  bash "$HERE/restore-verify.sh" "${NE2_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1
  vrc=$?
  if [ "$vrc" != "0" ]; then
    log "显式允许缺 etc：backup exit 4 + verify 拒绿灯（exit $vrc）"
  else
    fail "缺 etc（显式允许）的产物 verify 不应给绿灯"
  fi
fi

# ── M. 活跃写入卷：file changed 是警告不是硬失败（R2-2 回归）────────────
LIVEVOL="$WORK/live-vol"
mkdir -p "$LIVEVOL"
# 造 128MB 大文件（gzip -1 压缩窗口内 tar 仍在读），后台进程无限循环改写
# 直到备份结束被 kill——消除「写入循环先于 tar 读完而结束」的竞态漏测
dd if=/dev/urandom of="$LIVEVOL/bigfile" bs=1M count=128 2>/dev/null
( while :; do printf 'Z' | dd of="$LIVEVOL/bigfile" bs=1M seek=0 conv=notrunc 2>/dev/null; done ) &
WRITER_PID=$!
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-live" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_VOLUMES="$LIVEVOL" \
    YX_BACKUP_REMOTE="$REMOTE_DIR" \
    bash "$HERE/backup.sh" --no-prune > /dev/null 2> "$WORK/backup-live.err"
rc=$?
kill $WRITER_PID 2>/dev/null; wait $WRITER_PID 2>/dev/null
if [ "$rc" = "4" ]; then
  LV_DEST=$(ls -d "$WORK/backups-live"/2*/ 2>/dev/null | head -1)
  if [ -n "$LV_DEST" ]; then
    [ "$(jq -r '.overallStatus' "${LV_DEST%/}/manifest.json" 2>/dev/null)" = "partial_warnings" ] || fail "活跃卷备份 overallStatus 应为 partial_warnings"
    jq -e '.volumesReadWarnings | length > 0' "${LV_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "volumesReadWarnings 应记录活跃卷"
    jq -e '.failedItems | length == 0' "${LV_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "file changed 不应进 failedItems（它不是硬失败）"
    [ -f "${LV_DEST%/}/vol-$(printf '%s' "$LIVEVOL" | sed 's#[^a-zA-Z0-9_.-]#_#g').tar.gz" ] || fail "活跃卷归档应存在（截至读取时刻的内容）"
    # 异地上传不应被阻断
    [ "$(jq -r '.offsite.status' "${LV_DEST%/}/manifest.json" 2>/dev/null)" = "uploaded" ] || fail "file changed 不应阻断异地上传"
    # verify 不给绿灯（R2-3）
    bash "$HERE/restore-verify.sh" "${LV_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1
    vrc=$?
    if [ "$vrc" = "4" ]; then
      log "活跃写入卷：backup exit 4 + 归档保留 + volumesReadWarnings 明细 + 上传不阻断 + verify exit 4（R2-2/R2-3 修复实证）"
    else
      fail "partial_warnings 产物 verify 应 exit 4（不给绿灯），实际 $vrc"
    fi
  else
    fail "活跃卷备份没有产物目录"
  fi
elif [ "$rc" = "1" ]; then
  fail "file changed 被当成硬失败 exit 1（R2-2 未修复）"
elif [ "$rc" = "0" ]; then
  # 写入没命中 tar 窗口是竞态偶然——不算失败但如实记录
  log "注意：本轮写入未命中 tar 读取窗口（竞态），exit 0；R2-2 路径未被本轮覆盖"
else
  fail "活跃卷备份退出码异常: $rc"
fi

# ── N. 伪造 partial_warnings manifest：verify 必拒绿灯 ──────────────────
cp -r "$DEST" "$WORK/forgedpartial"
python3 - "$WORK/forgedpartial/manifest.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m["overallStatus"] = "partial_warnings"
m["volumesReadWarnings"] = ["yx-cloud_study-data"]
json.dump(m, open(p, "w"), ensure_ascii=False, indent=2)
PYEOF
( cd "$WORK/forgedpartial" && {
    grep -v ' manifest\.json$' SHA256SUMS
    sha256sum manifest.json 2>/dev/null || shasum -a 256 manifest.json
  } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
bash "$HERE/restore-verify.sh" "$WORK/forgedpartial" --pg-image "$PG_IMAGE" >/dev/null 2>&1
vrc=$?
if [ "$vrc" = "4" ]; then
  log "伪造 partial_warnings：verify exit 4（R2-3 修复实证）"
else
  fail "伪造 partial_warnings 产物 verify 应 exit 4，实际 $vrc"
fi

# ── O. 含 socket 的卷：socket 不产成员，backup exit 4 但 verify 必须干净 ──
# （R3-3 回归：socket 计 others 会让 verify 成员比对恒失败）
SOCKVOL="$WORK/socket-vol"
mkdir -p "$SOCKVOL"
printf 'synthetic\n' > "$SOCKVOL/content-file"
python3 -c "import socket; s=socket.socket(socket.AF_UNIX); s.bind('$SOCKVOL/test.sock')" 2>/dev/null \
  || { echo "无法创建 unix socket" >&2; exit 2; }
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-sock" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_VOLUMES="$SOCKVOL" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune >/dev/null 2>&1
rc=$?
[ "$rc" = "4" ] || [ "$rc" = "3" ] || fail "socket 卷备份应走警告路径（exit 4/3），实际 $rc"
SK_DEST=$(ls -d "$WORK/backups-sock"/2*/ 2>/dev/null | head -1)
if [ -n "$SK_DEST" ]; then
  bash "$HERE/restore-verify.sh" "${SK_DEST%/}" --pg-image "$PG_IMAGE" > "$WORK/verify-sock.log" 2>&1
  vrc=$?
  if [ "$vrc" = "4" ]; then
    log "含 socket 的卷：backup exit $rc + verify exit 4（socket 不计成员，比对干净，R3-3 修复实证）"
  elif grep -q '成员数' "$WORK/verify-sock.log" 2>/dev/null; then
    fail "socket 被计入成员导致 verify 成员比对失败（R3-3 未修复）"
  else
    fail "socket 卷 verify 异常退出: $vrc"
  fi
fi

# ── P. 活跃删除卷：File removed 是警告不是硬失败（R3-2 回归）─────────────
# GNU tar 1.34/1.35 实际输出大写 `File removed before we read it`——
# 小写匹配曾失效导致活跃删除场景硬失败 exit 1 并跳过上传。
RMVOL="$WORK/rmtest-vol"
mkdir -p "$RMVOL"
dd if=/dev/urandom of="$RMVOL/bigfile" bs=1M count=128 2>/dev/null
i=1; while [ $i -le 200 ]; do printf 'synthetic\n' > "$RMVOL/victim_$i"; i=$((i+1)); done
# 后台删除器：200 个 victim 以 50ms 间隔连续删除（总计约 10 秒）——
# 覆盖「tar 扫描目录入名单」到「tar 实际读到该文件」的整个窗口；
# readdir 顺序不定，但删除在时间上铺满窗口，无论 tar 先读哪部分都有
# victim 在 tar 读到之前被删掉（早于扫描的删除是 no-op 无害）。
( i=1; while [ $i -le 200 ]; do rm -f "$RMVOL/victim_$i" 2>/dev/null; sleep 0.05; i=$((i+1)); done ) &
DEL_PID=$!
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-rm" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_VOLUMES="$RMVOL" \
    YX_BACKUP_REMOTE="$REMOTE_DIR" \
    bash "$HERE/backup.sh" --no-prune >/dev/null 2> "$WORK/backup-rm.err"
rc=$?
wait $DEL_PID 2>/dev/null
if [ "$rc" = "4" ]; then
  RM_DEST=$(ls -d "$WORK/backups-rm"/2*/ 2>/dev/null | head -1)
  if [ -n "$RM_DEST" ]; then
    jq -e '.volumesReadWarnings | length > 0' "${RM_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "File removed 场景 volumesReadWarnings 应记录该卷"
    [ "$(jq -r '.offsite.status' "${RM_DEST%/}/manifest.json" 2>/dev/null)" = "uploaded" ] || fail "File removed 不应阻断异地上传"
    bash "$HERE/restore-verify.sh" "${RM_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1
    vrc=$?
    if [ "$vrc" = "4" ]; then
      log "活跃删除卷：backup exit 4 + 上传不阻断 + verify exit 4（File removed 大写 F 匹配生效，R3-2 修复实证）"
    else
      fail "活跃删除卷 verify 异常: $vrc（应 exit 4）"
    fi
  fi
elif [ "$rc" = "1" ]; then
  fail "File removed 被当成硬失败 exit 1（大小写匹配仍失效，R3-2 未修复）"
elif [ "$rc" = "0" ]; then
  # 删除全部命中 tar 扫描之前是竞态偶然——不算失败但如实记录
  log "注意：本轮删除全部早于 tar 扫描（竞态），exit 0；R3-2 路径未被本轮覆盖"
else
  fail "活跃删除卷备份退出码异常: $rc"
fi

# ── Q. gzip 截断：坏归档绝不进入 ok/上传路径（R3-1 回归）─────────────────
# ulimit -f 512 限制单文件 512KB：4MB 卷的压缩产物被截断。tar 正常退出、
# stderr 为空——空 stderr 曾被误判 benign，坏归档假绿灯 exit 0 并上传异地。
TRVOL="$WORK/trunc-vol"
mkdir -p "$TRVOL"
dd if=/dev/urandom of="$TRVOL/bigfile" bs=1M count=4 2>/dev/null
(
  ulimit -f 512 2>/dev/null
  env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-tr" \
      YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
      YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
      YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
      YX_BACKUP_VOLUMES="$TRVOL" \
      YX_BACKUP_REMOTE="$REMOTE_DIR" \
      bash "$HERE/backup.sh" --no-prune >/dev/null 2> "$WORK/backup-tr.err"
  echo "backup-rc=$?" > "$WORK/tr-rc.txt"
)
rc=$(sed -n 's/^backup-rc=//p' "$WORK/tr-rc.txt")
TR_DEST=$(ls -d "$WORK/backups-tr"/2*/ 2>/dev/null | head -1)
TR_ARCHIVE="$TRVOL"
TR_ARCHIVE="$(printf '%s' "$TRVOL" | sed 's#[^a-zA-Z0-9_.-]#_#g')"
if [ "$rc" != "0" ]; then
  [ "$(jq -r '.overallStatus' "${TR_DEST%/}/manifest.json" 2>/dev/null)" = "failed" ] || fail "gzip 截断时 overallStatus 应为 failed"
  jq -e '.failedItems | length > 0' "${TR_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "gzip 截断时 failedItems 应记录该卷"
  # 坏归档不进入产物、不上传
  [ ! -f "${TR_DEST%/}/vol-$TR_ARCHIVE.tar.gz" ] || fail "截断坏归档不应保留在产物里"
  [ ! -f "$REMOTE_DIR/$(basename "${TR_DEST%/}")/vol-$TR_ARCHIVE.tar.gz" ] || fail "截断坏归档不应上传到异地"
  log "gzip 截断负例：backup exit $rc + failed + 坏归档不入产物不上传（R3-1 修复实证）"
else
  fail "gzip 截断的坏归档假绿灯 exit 0（R3-1 未修复）"
fi

# ── J. prune 行为 ──────────────────────────────────────────────────────
for n in 01 02 03 04 05; do mkdir -p "$WORK/backups/2026010${n}T000000Z"; done
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="" \
    YX_BACKUP_PRUNE_KEEP=2 \
    bash "$HERE/backup.sh" >/dev/null 2>&1
left=$(ls -d "$WORK/backups"/2*/ 2>/dev/null | wc -l | tr -d ' ')
[ "$left" -le 2 ] || fail "prune-keep=2 后仍剩 $left 份本地副本"
log "本地保留清理行为正确（保留最近 2 份，剩 $left 份）"

# ── 总结 ────────────────────────────────────────────────────────────────
if [ "$FAILURES" -gt 0 ]; then
  echo "[selftest] 失败 $FAILURES 项；演示目录保留在 $WORK" >&2
  KEEP=1
  exit 1
fi
log "全部断言通过"
[ "$KEEP" = 1 ] && log "--keep：演示目录保留在 $WORK"
exit 0
