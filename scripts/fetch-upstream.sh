#!/bin/sh
# 获取 upstream/ 下的三个上游只读副本（不入库）。
# 用法：sh scripts/fetch-upstream.sh
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/upstream"
mkdir -p "$DEST"

fetch() {
  name="$1"; url="$2"; commit="$3"
  dir="$DEST/$name"
  if [ -d "$dir/.git" ]; then
    echo "skip  $name (已存在)"
    return 0
  fi
  echo "clone $name @ $commit"
  git clone --filter=blob:none --no-checkout "$url" "$dir"
  git -C "$dir" checkout --detach "$commit"
}

fetch ag-ui                    https://github.com/ag-ui-protocol/ag-ui.git                  497efca88695fac56df65d99d1330c1c52670196
fetch deepseek-harness         https://github.com/deepseek-ai/deepseek-harness.git            841f76d3c51966375ebed9b25512ebce4ac02079
fetch dsh-superagent-prototype https://github.com/deepseek-ai/dsh-superagent-prototype.git  8c32a9dc5d72c033816c6a8110b37f40cf94fba4

echo "done -> $DEST"
