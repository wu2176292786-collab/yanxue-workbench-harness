#!/bin/bash
# PPT 工作区一键启动（自动加载生图密钥，支持「AI 生成新照片」）
cd "$(dirname "$0")"
[ -f ~/yx-work/keys/photo-deck.env ] && source ~/yx-work/keys/photo-deck.env
# 幂等重启：先清掉占用 4199 的旧进程
OLD=$(lsof -nP -iTCP:4199 -sTCP:LISTEN -t 2>/dev/null)
[ -n "$OLD" ] && kill $OLD 2>/dev/null && sleep 1
echo "启动 PPT 工作区…"
npx tsx ../../backend/photo-deck/workspace.ts &
SERVER_PID=$!
sleep 2
echo ""
echo "  工作区地址: http://127.0.0.1:4199"
echo "  停止: kill $SERVER_PID 或 Ctrl+C"
echo ""
open "http://127.0.0.1:4199" 2>/dev/null
wait $SERVER_PID
