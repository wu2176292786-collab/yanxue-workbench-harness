#!/bin/sh
# study-mock 容器入口：空卷播种 → 启动服务。
# 只在 /data 没有任何 JSONL 时复制种子，绝不覆盖已有数据。
set -eu

DATA_DIR="${YX_DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/files"

if [ ! -f "$DATA_DIR/templates.jsonl" ] && [ -f /seed/data/templates.jsonl ]; then
  echo "[entrypoint] seeding templates.jsonl into empty data volume"
  cp /seed/data/templates.jsonl "$DATA_DIR/templates.jsonl"
fi

exec "$@"
