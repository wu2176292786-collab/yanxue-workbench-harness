#!/usr/bin/env bash
# restore-verify.sh — 备份产物的恢复校验
#
# 对 backup.sh 的一份产物做「能恢复、恢复后对得上」的验证，全程离线、
# 不连接生产：
#   0. manifest.json 语义闸（先于一切）：manifest 必须存在且合法；
#      overallStatus=failed → 失败；volumesMissing/failedItems 非空 → 失败；
#      databases 为空 → 失败；etcYx 声明 archived 但归档缺失 → 失败。
#      ——每周恢复演练是备份有效性的唯一自动证据，失败/不完整备份绝不给绿灯。
#   1. SHA256SUMS 全量校验（覆盖 manifest.json 本身），并核对校验和清单
#      与产物文件集合一致（有文件不在清单里 = 不受检 = 失败）；
#   2. 把每个 pg_dump 恢复进一个全新的临时 PostgreSQL docker 容器，
#      逐表 count(*) 与备份时刻清单比对（多了/少了/数量不一致都失败）；
#   3. 每个卷归档、/etc/yx 归档做完整解包测试（不只是 gzip -t），并核对
#      成员计数与 manifest 记录的 files+dirs+links+others 一致（缺失文件
#      会露出；socket 不归档为成员，按 GNU tar 实际行为不计入——见 README）。
#
# 安全：临时容器随机口令、随机名字、无端口发布；销毁用 docker rm -f -v
#（连匿名卷一起删——恢复出来的数据库副本绝不留存磁盘）。恢复出来的
# 数据只用于计数比对，不打印内容。
#
# 用法: restore-verify.sh <backup-dir> [--pg-image postgres:17-bookworm]
# 退出码: 0 通过；1 校验失败（失败产物/不完整清单/行数不符/篡改）；
#         2 用法/环境问题；
#         4 产物本身是 partial_warnings（备份不完整）——数据层校验即便
#           全对也不给绿灯，与 backup.sh 的退出码 4 语义一致。
#
# shellcheck shell=bash
set -uo pipefail

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077

log() { printf '[yx-restore-verify %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
err() { printf '[yx-restore-verify ERROR] %s\n' "$*" >&2; }
warn() { printf '[yx-restore-verify WARN] %s\n' "$*" >&2; }

usage() {
  cat >&2 <<'EOF'
用法: restore-verify.sh <backup-dir> [--pg-image <image>]

  backup-dir   backup.sh 的一份产物目录（含 manifest.json / SHA256SUMS）
  --pg-image   临时恢复容器镜像（默认 postgres:17-bookworm）
EOF
}

BACKUP_DIR=""
PG_IMAGE=postgres:17-bookworm
while [ $# -gt 0 ]; do
  case "$1" in
    --pg-image) PG_IMAGE=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) if [ -z "$BACKUP_DIR" ]; then BACKUP_DIR=$1; shift; else err "多余参数: $1"; usage; exit 2; fi ;;
  esac
done
[ -z "$BACKUP_DIR" ] && { usage; exit 2; }
[ -d "$BACKUP_DIR" ] || { err "产物目录不存在: $BACKUP_DIR"; exit 2; }
BACKUP_DIR=$(cd "$BACKUP_DIR" && pwd)

missing=""
for c in docker python3 jq gzip tar; do
  command -v "$c" >/dev/null 2>&1 || missing="$missing $c"
done
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 \
  || missing="$missing sha256sum-or-shasum"
[ -n "$missing" ] && { err "缺少依赖命令:$missing"; exit 2; }
docker info >/dev/null 2>&1 || { err "docker 守护进程不可达"; exit 2; }

FAILURES=0
fail() { err "$*"; FAILURES=$((FAILURES + 1)); }

# ── 0. manifest 语义闸 ──────────────────────────────────────────────────
MANIFEST="$BACKUP_DIR/manifest.json"
if [ ! -f "$MANIFEST" ]; then
  fail "缺少 manifest.json"
  err "恢复校验未通过: $FAILURES 项失败"
  exit 1
fi

# 语义闸在 python 里一次判完，输出人性化原因；任一触发即失败（但仍继续
# 做后续校验，让报告完整）
MANIFEST_GATE=$(python3 - "$MANIFEST" <<'PYEOF'
import json, sys
problems = []
try:
    with open(sys.argv[1]) as fh:
        m = json.load(fh)
except Exception as e:
    print("manifest.json 不是合法 JSON: %s" % type(e).__name__)
    sys.exit(0)
if not isinstance(m, dict):
    problems.append("manifest.json 不是对象")
else:
    status = m.get("overallStatus")
    if status == "failed":
        problems.append("overallStatus=failed —— 这份备份本身就是失败产物，不存在「恢复可用」")
    elif status not in ("ok", "partial_warnings"):
        problems.append("overallStatus 缺失或非法: %r" % status)
    missing = m.get("volumesMissing") or []
    if missing:
        problems.append("volumesMissing 非空（%d 个声明卷未备份）: %s" % (len(missing), ", ".join(missing[:5])))
    failed_items = m.get("failedItems") or []
    if failed_items:
        problems.append("failedItems 非空: %s" % ", ".join(failed_items[:5]))
    dbs = m.get("databases")
    if not isinstance(dbs, list) or len(dbs) == 0:
        problems.append("databases 为空 —— 没有数据库导出可校验，备份不成立")
    else:
        for d in dbs:
            for k in ("label", "db", "user", "dumpFile", "countsFile"):
                if k not in d:
                    problems.append("数据库条目缺字段 %s (label=%s)" % (k, d.get("label", "?")))
    etc = m.get("etcYx") or {}
    if etc.get("status") != "archived":
        problems.append("etcYx.status=%r —— 密钥目录没有归档，灾后重建的根缺失，备份不成立" % etc.get("status"))
    elif not etc.get("file"):
        problems.append("etcYx 声明 archived 但无文件名")
    if status == "partial_warnings":
        print("NOTICE: overallStatus=partial_warnings —— 备份不完整，校验继续进行但退出码为 4（不给绿灯）")
for p in problems:
    print(p)
PYEOF
)
PARTIAL_PRODUCT=0
if [ -n "$MANIFEST_GATE" ]; then
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    case "$line" in
      NOTICE:*partial_warnings*) PARTIAL_PRODUCT=1; warn "${line#NOTICE: }" ;;
      NOTICE:*) warn "${line#NOTICE: }" ;;
      *) fail "manifest 语义闸: $line" ;;
    esac
  done <<EOF
$MANIFEST_GATE
EOF
fi

# ── 1. SHA256SUMS + 文件集合一致性 ──────────────────────────────────────
SHA_TMP=$(mktemp)
chmod 600 "$SHA_TMP"
if [ ! -f "$BACKUP_DIR/SHA256SUMS" ]; then
  fail "缺少 SHA256SUMS，无法确认产物完整性"
else
  log "校验 SHA256SUMS..."
  if ( cd "$BACKUP_DIR" && {
        if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi
       } >/dev/null 2>"$SHA_TMP"; ); then
    n=$(wc -l < "$BACKUP_DIR/SHA256SUMS" | tr -d ' ')
    log "SHA256SUMS: $n 个文件全部一致"
  else
    fail "SHA256SUMS 校验不通过: $(head -1 "$SHA_TMP" | cut -c1-120)"
  fi
  # 文件集合一致性：清单外的产物文件不受校验和保护。
  # SHA256SUMS 行格式 "<hash>  <filename>"（两空格），用 awk 取文件名比对。
  # capture-first（2026-12-22 SIGPIPE 面统一收口，见 deploy/cloud/lib-runsc.sh 头注）：
  # awk | grep -qx 命中即退关管道，producer 尚未写完会吃 SIGPIPE。先捕获再判定。
  UNCOVERED=$(cd "$BACKUP_DIR" && {
    sha_names="$(awk '{print $NF}' SHA256SUMS)"
    for f in $(ls *.dump *.tar.gz *.counts.txt manifest.json 2>/dev/null | LC_ALL=C sort); do
      grep -qx "$f" <<<"$sha_names" || printf '%s\n' "$f"
    done; } )
  if [ -n "$UNCOVERED" ]; then
    fail "有产物文件不在 SHA256SUMS 里（不受完整性保护）: $(printf '%s' "$UNCOVERED" | tr '\n' ' ')"
  fi
  # manifest 引用的文件都必须存在于 SHA256SUMS
  REFERENCED=$(jq -r '[.databases[]?.dumpFile, .databases[]?.countsFile, .volumes[]?.file, .etcYx.file] | map(select(. != null)) | .[]' "$MANIFEST" 2>/dev/null)
  MISSING_REFS=""
  sha_names_ref="$(awk '{print $NF}' "$BACKUP_DIR/SHA256SUMS" 2>/dev/null || true)"
  while IFS= read -r rf; do
    [ -z "$rf" ] && continue
    grep -qx "$rf" <<<"$sha_names_ref" || MISSING_REFS="$MISSING_REFS $rf"
  done <<EOF
$REFERENCED
EOF
  [ -n "$MISSING_REFS" ] && fail "manifest 引用的文件不在 SHA256SUMS 里:$MISSING_REFS"
fi
rm -f "$SHA_TMP"

# ── 2. 数据库恢复到临时容器并核对行数 ────────────────────────────────────
DB_COUNT=$(jq '.databases | length' "$MANIFEST" 2>/dev/null || echo 0)

COUNTS_SQL_FILE=$(mktemp)
chmod 600 "$COUNTS_SQL_FILE"
cat > "$COUNTS_SQL_FILE" <<'SQL'
DO $$
DECLARE r record; cnt bigint;
BEGIN
  FOR r IN
    SELECT n.nspname AS s, c.relname AS t
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p')
      AND n.nspname NOT IN ('pg_catalog','information_schema')
    ORDER BY 1, 2
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I', r.s, r.t) INTO cnt;
    RAISE NOTICE '%.%|%', r.s, r.t, cnt;
  END LOOP;
END $$;
SQL

extract_counts() {
  grep '^NOTICE:' | sed 's/^NOTICE:  *//' | LC_ALL=C sort
}

CONTAINER=""
COUNTS_TMP=$(mktemp)
chmod 600 "$COUNTS_TMP"
EXTRACT_TMP=$(mktemp -d)
chmod 700 "$EXTRACT_TMP"
cleanup() {
  # -v：连匿名卷一起删——恢复出来的数据库副本绝不留存磁盘。
  # EXTRACT_TMP 里可能有解包出的密钥明文（etc-yx），信号中断也必须清掉。
  [ -n "$CONTAINER" ] && docker rm -f -v "$CONTAINER" >/dev/null 2>&1
  rm -rf "$EXTRACT_TMP"
  rm -f "$COUNTS_SQL_FILE" "$COUNTS_TMP"
}
# 覆盖 SIGINT/SIGTERM，中断也要销毁容器、匿名卷和解包临时目录
trap cleanup EXIT INT TERM

if [ "$DB_COUNT" -gt 0 ]; then
  CONTAINER="yx-rv-$(python3 -c 'import secrets; print(secrets.token_hex(4))')"
  BOOT_PW=$(python3 -c 'import secrets; print(secrets.token_hex(24))')
  log "启动临时 PostgreSQL 容器 $CONTAINER（$PG_IMAGE）..."
  # --pull=never：声称离线就真离线；镜像不存在就如实失败。
  # --network none：恢复校验全程不需要网络，容器连默认 bridge 都不给。
  if ! docker run -d --pull=never --network none --name "$CONTAINER" -e POSTGRES_PASSWORD="$BOOT_PW" "$PG_IMAGE" >/dev/null 2>&1; then
    fail "临时容器启动失败（镜像 $PG_IMAGE 是否已在本地？离线模式不拉取）"
  else
    unset BOOT_PW
    # 等待就绪（最多 60 秒）
    ready=0
    for i in $(seq 1 30); do
      if docker exec "$CONTAINER" pg_isready -U postgres >/dev/null 2>&1; then ready=1; break; fi
      sleep 2
    done
    if [ "$ready" != 1 ]; then
      fail "临时容器 60 秒内未就绪"
    else
      idx=0
      while [ "$idx" -lt "$DB_COUNT" ]; do
        label=$(jq -r ".databases[$idx].label" "$MANIFEST")
        db=$(jq -r ".databases[$idx].db" "$MANIFEST")
        user=$(jq -r ".databases[$idx].user // \"postgres\"" "$MANIFEST")
        dump_file=$(jq -r ".databases[$idx].dumpFile" "$MANIFEST")
        counts_file=$(jq -r ".databases[$idx].countsFile" "$MANIFEST")
        idx=$((idx + 1))
        # manifest 不受认证保护——标识符必须白名单校验，拒绝注入面
        case "$db" in
          ''|*[!A-Za-z0-9_]*) fail "数据库名含非法字符，拒绝: $db"; continue ;;
        esac
        case "$label" in
          ''|*[!A-Za-z0-9_-]*) fail "数据库标签含非法字符，拒绝: $label"; continue ;;
        esac
        if [ ! -f "$BACKUP_DIR/$dump_file" ]; then fail "缺少导出文件: $dump_file"; continue; fi
        if [ ! -f "$BACKUP_DIR/$counts_file" ]; then fail "缺少行数清单: $counts_file"; continue; fi
        # 建库（已存在则先删，保证幂等重跑）。管理连接用 template1：
        # 待恢复的库可能就叫 postgres，不能连自己删自己。
        docker exec "$CONTAINER" psql -U postgres -d template1 -qc \
          "DROP DATABASE IF EXISTS \"$db\";" >/dev/null 2>&1
        if ! docker exec "$CONTAINER" psql -U postgres -d template1 -qc \
          "CREATE DATABASE \"$db\";" >/dev/null 2>&1; then
          fail "临时库创建失败: $db"
          continue
        fi
        # pg_restore：dump 经 stdin 喂给容器，不在宿主机落临时明文
        if ! docker exec -i "$CONTAINER" pg_restore -U postgres -d "$db" --no-owner --exit-on-error \
            < "$BACKUP_DIR/$dump_file" >/dev/null 2>&1; then
          fail "pg_restore 失败: $label ($db)"
          continue
        fi
        # 逐表行数比对（精确 count(*)），与备份侧同一 SQL 同一提取口径；
        # psql 把 RAISE NOTICE 写到 stderr——合并输出流再提取
        if ! docker exec -i "$CONTAINER" psql -U postgres -d "$db" --set ON_ERROR_STOP=1 \
            < "$COUNTS_SQL_FILE" 2>&1 | extract_counts > "$COUNTS_TMP"; then
          fail "恢复后行数查询失败: $label"
          continue
        fi
        expected=$(LC_ALL=C sort "$BACKUP_DIR/$counts_file")
        actual=$(cat "$COUNTS_TMP")
        : > "$COUNTS_TMP"
        if [ "$expected" = "$actual" ]; then
          n=$(printf '%s\n' "$expected" | grep -c '|' || true)
          log "数据库 $label: 恢复成功，$n 张表行数与备份时刻全部一致"
        else
          fail "数据库 $label: 行数不一致！diff 行数: $(diff <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") | grep -c '^[<>]' || true)（明细不打印表内容，可用 diff 手工核对两个清单文件）"
        fi
      done
    fi
  fi
  docker rm -f -v "$CONTAINER" >/dev/null 2>&1
  CONTAINER=""
  log "临时容器已销毁（含匿名卷，无数据库副本残留）"
fi

# ── 3. 卷/密钥归档完整性与成员计数 ───────────────────────────────────────
# EXTRACT_TMP 已在前面创建并由 trap 保障清理（含信号中断）
for archive in "$BACKUP_DIR"/*.tar.gz; do
  [ -e "$archive" ] || continue
  base=$(basename "$archive")
  # 完整解包测试（不只是 gzip -t）：解压到临时目录，任何 tar/gzip 层损坏都会露出
  if ! tar -xzf "$archive" -C "$EXTRACT_TMP" >/dev/null 2>&1; then
    fail "归档解包失败: $base"
    continue
  fi
  rm -rf "$EXTRACT_TMP"/* "$EXTRACT_TMP"/.[!.]* "$EXTRACT_TMP"/..?* 2>/dev/null
  members=$(tar -tzf "$archive" 2>/dev/null | wc -l | tr -d ' ')
  if [ "$members" -gt 0 ]; then
    log "归档 $base: 解包测试通过，$members 个成员"
  else
    fail "归档 tar 不可读或为空: $base"
  fi
done
rm -rf "$EXTRACT_TMP"/* "$EXTRACT_TMP"/.[!.]* "$EXTRACT_TMP"/..?* 2>/dev/null

# 成员计数与 manifest 精确比对：members == files + dirs + links + others
#（GNU tar 实证：普通文件、目录、符号链接、fifo、块/字符设备各占一个成员；
# socket 只发「socket ignored」不产成员，所以 backup 的 others 计数不含
# socket（单列 sockets 字段）。顶层 ./ 条目即根目录本身，find 的目录计数
# 已含根。兼容没有 links/others 字段的旧版 manifest：缺失按 0）
if [ -f "$MANIFEST" ]; then
  vol_len=$(jq '.volumes | length' "$MANIFEST" 2>/dev/null || echo 0)
  vi=0
  while [ "$vi" -lt "$vol_len" ]; do
    vfile=$(jq -r ".volumes[$vi].file" "$MANIFEST")
    ventry=$(jq -r ".volumes[$vi].entry" "$MANIFEST")
    vfiles=$(jq -r ".volumes[$vi].files" "$MANIFEST")
    vdirs=$(jq -r ".volumes[$vi].dirs" "$MANIFEST")
    vlinks=$(jq -r ".volumes[$vi].links // 0" "$MANIFEST")
    vothers=$(jq -r ".volumes[$vi].others // 0" "$MANIFEST")
    vi=$((vi + 1))
    if [ ! -f "$BACKUP_DIR/$vfile" ]; then
      fail "manifest 记录的卷归档缺失: $vfile ($ventry)"
      continue
    fi
    members=$(tar -tzf "$BACKUP_DIR/$vfile" 2>/dev/null | wc -l | tr -d ' ')
    expected_members=$((vfiles + vdirs + vlinks + vothers))
    if [ "$members" != "$expected_members" ]; then
      # 已在 volumesReadWarnings 里的卷：备份时处于活跃写入/删除，计数本身就
      # 是竞态快照（tar 读到的文件可能随后被删、扫描后被删的文件不进归档）——
      # 成员差异是该卷「截至读取时刻」语义的固有部分，降级为提示不判失败；
      # 归档可读性仍由上面的完整解包测试保证。无警告的干净卷计数必须精确，
      # 不符即失败（备份不完整或记录失真）。
      if jq -e --arg v "$ventry" '.volumesReadWarnings // [] | index($v)' "$MANIFEST" >/dev/null 2>&1; then
        warn "卷 $ventry 成员数($members)与计数($expected_members)有差异——该卷备份时处于活跃写入/删除（volumesReadWarnings 在册），差异属竞态快照固有语义"
      else
        fail "卷归档成员数($members)与备份时计数($vfiles 文件 + $vdirs 目录 + $vlinks 链接 + $vothers 其他)不符: $ventry —— 备份不完整或记录失真"
      fi
    fi
  done
  # etc-yx 同样核对
  etc_file=$(jq -r '.etcYx.file // empty' "$MANIFEST" 2>/dev/null)
  if [ -n "$etc_file" ]; then
    if [ ! -f "$BACKUP_DIR/$etc_file" ]; then
      fail "etcYx 声明 archived 但归档缺失: $etc_file"
    else
      etc_f=$(jq -r '.etcYx.files' "$MANIFEST")
      etc_d=$(jq -r '.etcYx.dirs // 0' "$MANIFEST")
      etc_l=$(jq -r '.etcYx.links // 0' "$MANIFEST")
      etc_o=$(jq -r '.etcYx.others // 0' "$MANIFEST")
      members=$(tar -tzf "$BACKUP_DIR/$etc_file" 2>/dev/null | wc -l | tr -d ' ')
      expected_members=$((etc_f + etc_d + etc_l + etc_o))
      if [ "$members" != "$expected_members" ]; then
        fail "etc-yx 归档成员数($members)与计数($etc_f 文件 + $etc_d 目录 + $etc_l 链接 + $etc_o 其他)不符"
      fi
    fi
  fi
fi

# ── 总结 ────────────────────────────────────────────────────────────────
if [ "$FAILURES" -gt 0 ]; then
  err "恢复校验未通过: $FAILURES 项失败"
  exit 1
fi
if [ "$PARTIAL_PRODUCT" = 1 ]; then
  # 数据层全对但产物本身不完整——不给绿灯；退出码 4 与 backup.sh 语义一致
  err "产物数据层校验全对，但备份本身不完整（partial_warnings）——按退出码 4 处理，需要人工核对缺失部分"
  exit 4
fi
log "恢复校验全部通过: $BACKUP_DIR"
exit 0
