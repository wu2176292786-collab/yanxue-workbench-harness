#!/bin/sh
# 研学数据后端（无生图）：项目 / 模板 / 素材 / 方案解析，端口 8896
# 幂等重启：先清掉占用本端口的旧进程，避免"新的没起来、旧的被判死刑"的半交接状态
cd "$(dirname "$0")/study-mock/server"
OLD=$(lsof -nP -iTCP:8896 -sTCP:LISTEN -t 2>/dev/null)
if [ -n "$OLD" ]; then
  kill $OLD 2>/dev/null
  for i in 1 2 3 4 5 6; do
    [ -z "$(lsof -nP -iTCP:8896 -sTCP:LISTEN -t 2>/dev/null)" ] && break
    sleep 1
  done
fi
export PATH="$(cd ../.. && pwd)/.tools/node-v24.22.3-darwin-arm64/bin:$PATH"
export PORT=8896 YX_DATA_DIR="$(cd .. && pwd)/data"
# 本机没有实例代理来签浏览器操作证明：让界面请求算用户。只在本机开发（不校验租户令牌）时生效，线上不能设。
export NODE_ENV=development TENANT_AUTH_MODE=off YX_LOCAL_TRUST_BROWSER=1
unset OPENAI_API_KEY OPENAI_COMPAT_API_KEY ARK_API_KEY MINIMAX_API_KEY
exec ./node_modules/.bin/tsx src/index.ts
