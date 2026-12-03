#!/bin/sh
# 启动隔离的研学 Harness（DSH_HOME=dsh-home，profile study，端口 3180）
# 幂等重启：先清掉占用本端口的旧进程，避免半交接状态（token 会轮换，重启后取新地址）
cd "$(dirname "$0")"
OLD=$(lsof -nP -iTCP:3180 -sTCP:LISTEN -t 2>/dev/null)
if [ -n "$OLD" ]; then
  kill $OLD 2>/dev/null
  for i in 1 2 3 4 5 6; do
    [ -z "$(lsof -nP -iTCP:3180 -sTCP:LISTEN -t 2>/dev/null)" ] && break
    sleep 1
  done
fi
export DSH_HOME="$PWD/dsh-home"
export PATH="$PWD/.tools/node-v24.22.3-darwin-arm64/bin:$PATH"
exec ./runtime/node_modules/.bin/dsh study --port 3180 --no-open
