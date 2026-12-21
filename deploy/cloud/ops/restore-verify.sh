#!/usr/bin/env bash
# restore-verify.sh — 备份产物的恢复校验
#
# 对 backup.sh 的一份产物做「能恢复、恢复后对得上」的验证，全程离线、
# 不连接生产：
#   1. SHA256SUMS 全量校验（任一产物字节损坏即失败）；
#   2. 把每个 pg_dump 恢复进一个全新的临时 PostgreSQL docker 容器，
#      逐表 count(*) 与备份时刻清单比对（多了/少了/数量不一致都失败）；
#   3. 每个卷归档、/etc/yx 归档做 gzip/tar 完整性测试并核对成员计数。
#
# 恢复出来的数据库、表名、行数只用于比对，不打印备份内容本身。
# 临时容器用随机口令、随机名字，结束后强制销毁。
#
# 用法: restore-verify.sh <backup-dir> [--pg-image postgres:17-bookworm]
# 退出码: 0 通过；1 校验失败；2 用法/环境问题
#
# shellcheck shell=bash
set -uo pipefail

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077

log() { printf '[yx-restore-verify %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
err() { printf '[yx-restore-verify ERROR] %s\n' "$*" >&2; }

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

# ── 1. SHA256SUMS ───────────────────────────────────────────────────────
if [ ! -f "$BACKUP_DIR/SHA256SUMS" ]; then
  fail "缺少 SHA256SUMS，无法确认产物完整性"
else
  log "校验 SHA256SUMS..."
  if ( cd "$BACKUP_DIR" && {
        if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi
       } >/dev/null 2>"$BACKUP_DIR/.sha-check.stderr"; ); then
    n=$(wc -l < "$BACKUP_DIR/SHA256SUMS" | tr -d ' ')
    log "SHA256SUMS: $n 个文件全部一致"
    rm -f "$BACKUP_DIR/.sha-check.stderr"
  else
    fail "SHA256SUMS 校验不通过: $(head -1 "$BACKUP_DIR/.sha-check.stderr" | cut -c1-120)"
    rm -f "$BACKUP_DIR/.sha-check.stderr"
  fi
fi

# ── 2. 数据库恢复到临时容器并核对行数 ────────────────────────────────────
MANIFEST="$BACKUP_DIR/manifest.json"
DB_COUNT=0
if [ ! -f "$MANIFEST" ]; then
  fail "缺少 manifest.json"
else
  DB_COUNT=$(jq '.databases | length' "$MANIFEST" 2>/dev/null || echo 0)
fi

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
cleanup() {
  [ -n "$CONTAINER" ] && docker rm -f "$CONTAINER" >/dev/null 2>&1
  rm -f "$COUNTS_SQL_FILE"
}
trap cleanup EXIT

if [ "$DB_COUNT" -gt 0 ]; then
  # 单容器恢复全部库：与生产分开部署无关，这里只验证数据本身可恢复。
  CONTAINER="yx-rv-$(python3 -c 'import secrets; print(secrets.token_hex(4))')"
  BOOT_PW=$(python3 -c 'import secrets; print(secrets.token_hex(24))')
  log "启动临时 PostgreSQL 容器 $CONTAINER（$PG_IMAGE）..."
  if ! docker run -d --name "$CONTAINER" -e POSTGRES_PASSWORD="$BOOT_PW" "$PG_IMAGE" >/dev/null 2>&1; then
    fail "临时容器启动失败（镜像 $PG_IMAGE 是否已拉取？）"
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
        dump_file=$(jq -r ".databases[$idx].dumpFile" "$MANIFEST")
        counts_file=$(jq -r ".databases[$idx].countsFile" "$MANIFEST")
        idx=$((idx + 1))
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
            < "$COUNTS_SQL_FILE" 2>&1 | extract_counts > /tmp/yx-rv-counts.$$; then
          fail "恢复后行数查询失败: $label"
          continue
        fi
        expected=$(LC_ALL=C sort "$BACKUP_DIR/$counts_file")
        actual=$(cat /tmp/yx-rv-counts.$$)
        rm -f /tmp/yx-rv-counts.$$
        if [ "$expected" = "$actual" ]; then
          n=$(printf '%s\n' "$expected" | grep -c '|' || true)
          log "数据库 $label: 恢复成功，$n 张表行数与备份时刻全部一致"
        else
          fail "数据库 $label: 行数不一致！diff 行数: $(diff <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") | grep -c '^[<>]' || true)（明细不打印表内容，可用 diff 手工核对两个清单文件）"
        fi
      done
    fi
  fi
  docker rm -f "$CONTAINER" >/dev/null 2>&1
  CONTAINER=""
  log "临时容器已销毁"
else
  err "警告: manifest 中没有数据库条目，跳过数据库恢复校验"
fi

# ── 3. 卷/密钥归档完整性 ────────────────────────────────────────────────
for archive in "$BACKUP_DIR"/*.tar.gz; do
  [ -e "$archive" ] || continue
  base=$(basename "$archive")
  if ! gzip -t "$archive" 2>/dev/null; then
    fail "归档 gzip 损坏: $base"
    continue
  fi
  members=$(tar -tzf "$archive" 2>/dev/null | wc -l | tr -d ' ')
  if [ "$members" -gt 0 ]; then
    log "归档 $base: gzip/tar 完整，$members 个成员"
  else
    fail "归档 tar 不可读或为空: $base"
  fi
done

# 卷成员计数与 manifest 比对（files+dirs 应等于 tar 成员数去掉顶层 ./ 自身口径差异，
# 这里只做下界校验：manifest 记 0 文件但归档非空、或归档成员数远小于计数，都报）
if [ -f "$MANIFEST" ]; then
  vol_len=$(jq '.volumes | length' "$MANIFEST" 2>/dev/null || echo 0)
  vi=0
  while [ "$vi" -lt "$vol_len" ]; do
    vfile=$(jq -r ".volumes[$vi].file" "$MANIFEST")
    ventry=$(jq -r ".volumes[$vi].entry" "$MANIFEST")
    vfiles=$(jq -r ".volumes[$vi].files" "$MANIFEST")
    vi=$((vi + 1))
    if [ ! -f "$BACKUP_DIR/$vfile" ]; then
      fail "manifest 记录的卷归档缺失: $vfile ($ventry)"
      continue
    fi
    members=$(tar -tzf "$BACKUP_DIR/$vfile" 2>/dev/null | wc -l | tr -d ' ')
    # tar 成员 ≈ files + dirs + 1（顶层 ./）；manifest files 为 0 时跳过下界检查
    if [ "$vfiles" != "0" ] && [ "$members" -lt "$vfiles" ]; then
      fail "卷归档成员数($members)少于备份时文件数($vfiles): $ventry —— 备份不完整"
    fi
  done
fi

# ── 总结 ────────────────────────────────────────────────────────────────
if [ "$FAILURES" -gt 0 ]; then
  err "恢复校验未通过: $FAILURES 项失败"
  exit 1
fi
log "恢复校验全部通过: $BACKUP_DIR"
exit 0
