#!/bin/sh
# 启动隔离的研学 Harness（DSH_HOME=dsh-home，profile study，端口 3180）
cd "$(dirname "$0")"
export DSH_HOME="$PWD/dsh-home"
export PATH="$PWD/.tools/node-v24.22.3-darwin-arm64/bin:$PATH"
exec ./runtime/node_modules/.bin/dsh study --port 3180 --no-open
