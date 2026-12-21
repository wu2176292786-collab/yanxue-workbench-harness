#!/usr/bin/env bash
# 构建种子供给（工作包 1-1 返修）：按 sources.txt 取回缺失/损坏的种子文件，
# 完成后自动用 verify.sh 复检（哈希不符即失败，不产出不可信种子）。
#
#   bash deploy/cloud/seeds/provision.sh <仓库根>
#
# 幂等：已通过校验的条目跳过。需要 curl、unzip、node（gz-from-raw）、
# python3+pip（wheelhouse）。wheelhouse 下载是交叉目标（manylinux x86_64），
# 在任意平台主机上执行均可。

set -euo pipefail

REPO_ROOT="$(cd "${1:-.}" && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
SOURCES="$HERE/sources.txt"

fail() { echo "[seeds] FAIL: $*" >&2; exit 1; }

# 先跑一遍校验收集失败条目对应的目录——简化实现：逐条按 manifest 判定。
need() {
  # $1 = 相对路径；缺失或哈希不符返回 0（需要补），否则返回 1。
  # 与 verify.sh 同一语义：.gz 条目锚定解压后内容。
  local path="$1" hash actual
  hash="$(grep "  $path\$" "$HERE/manifest.txt" | head -1 | cut -d' ' -f1)"
  [ -n "$hash" ] || return 0
  [ -f "$REPO_ROOT/$path" ] || return 0
  if [ "${path##*.}" = "gz" ]; then
    gunzip -t "$REPO_ROOT/$path" 2>/dev/null || return 0
    actual="$(gunzip -c "$REPO_ROOT/$path" | sha256sum | cut -d' ' -f1)"
  else
    actual="$(sha256sum "$REPO_ROOT/$path" | cut -d' ' -f1)"
  fi
  [ "$actual" = "$hash" ] || return 0
  return 1
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

while IFS= read -r line; do
  case "$line" in ''|'#'*) continue ;; esac
  kind="${line%%|*}"
  rest="${line#*|}"
  if [ "$kind" = "pip" ]; then
    pyver="${rest%%|*}"
    reqs="${rest#*|}"
    target_dir="study-mock/server/artwork/wheelhouse/$pyver"
    # 目录里清单文件全部存在才跳过（pip 不保证只补单个文件，缺失任一则整组重下；
    # 哈希对不对由最终 verify 把关）。
    missing=0
    while IFS= read -r mline; do
      case "$mline" in ''|'#'*) continue ;; esac
      mp="${mline#*  }"
      case "$mp" in "$target_dir/"*) [ -f "$REPO_ROOT/$mp" ] || missing=1 ;; esac
    done < "$HERE/manifest.txt"
    if [ "$missing" = "0" ]; then
      echo "[seeds] wheelhouse $pyver 文件齐全，跳过（哈希由 verify 把关）"
      continue
    fi
    echo "[seeds] 下载 wheelhouse ${pyver}（manylinux x86_64，含传递依赖）…"
    mkdir -p "$REPO_ROOT/$target_dir"
    echo "$reqs" | tr ' ' '\n' > "$TMP/req-$pyver.txt"
    python3 -m pip download -q --only-binary=:all: \
      --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 \
      --platform manylinux_2_24_x86_64 --platform manylinux_2_27_x86_64 --platform manylinux_2_28_x86_64 \
      --python-version "3.${pyver#cp3}" --implementation cp --abi "$pyver" --abi abi3 \
      -r "$TMP/req-$pyver.txt" -d "$REPO_ROOT/$target_dir" \
      || fail "pip download $pyver 失败"
    continue
  fi

  # 文件类条目：raw / zip-member / gz-from-raw
  target="${rest%%|*}"
  url_member="${rest#*|}"
  url="${url_member%%|*}"
  member=""
  case "$url_member" in *'|'*) member="${url_member#*|}" ;; esac

  need "$target" || { echo "[seeds] $target 已就位（哈希符），跳过"; continue; }
  echo "[seeds] 取回 $target …"
  mkdir -p "$REPO_ROOT/$(dirname "$target")"
  case "$kind" in
    raw)
      curl -sfL --max-time 600 -o "$REPO_ROOT/$target" "$url" || fail "下载失败 $url"
      ;;
    zip-member)
      [ -n "$member" ] || fail "zip-member 条目缺成员名：$line"
      curl -sfL --max-time 600 -o "$TMP/pkg.zip" "$url" || fail "下载失败 $url"
      rm -rf "$TMP/zx" && mkdir -p "$TMP/zx"
      unzip -o -q "$TMP/pkg.zip" -d "$TMP/zx" || fail "解压失败 $url"
      found="$(find "$TMP/zx" -name "$member" -type f | head -1)"
      [ -n "$found" ] || fail "zip 内找不到 $member"
      cp "$found" "$REPO_ROOT/$target"
      ;;
    gz-from-raw)
      curl -sfL --max-time 600 -o "$TMP/raw.bin" "$url" || fail "下载失败 $url"
      # 注意 node -e 的 argv 布局：没有脚本占位，业务参数从 argv[1] 开始。
      node -e '
        const fs = require("node:fs");
        const { gzipSync } = require("node:zlib");
        const [, src, dst] = process.argv;
        fs.writeFileSync(dst, gzipSync(fs.readFileSync(src), 6));
      ' "$TMP/raw.bin" "$REPO_ROOT/$target" || fail "gzip 生成失败 $target"
      ;;
    *) fail "未知条目类型 $kind" ;;
  esac
done < "$SOURCES"

echo
echo "[seeds] 取回完成，复检："
bash "$HERE/verify.sh" "$REPO_ROOT"
