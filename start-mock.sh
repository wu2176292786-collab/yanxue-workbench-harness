#!/bin/sh
# 研学数据后端（无生图）：项目 / 模板 / 素材 / 方案解析，端口 8896
cd "$(dirname "$0")/study-mock/server"
export PATH="$(cd ../.. && pwd)/.tools/node-v24.22.3-darwin-arm64/bin:$PATH"
export PORT=8896 YX_DATA_DIR="$(cd .. && pwd)/data"
unset OPENAI_API_KEY OPENAI_COMPAT_API_KEY ARK_API_KEY MINIMAX_API_KEY
exec ./node_modules/.bin/tsx src/index.ts
