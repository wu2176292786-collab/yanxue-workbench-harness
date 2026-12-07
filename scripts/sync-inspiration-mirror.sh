#!/usr/bin/env bash
# 灵感库镜像同步（2026-12-07 重建，事故后入库）。
#
# 两个公开案例库克隆在云主机 data/inspiration-mirror/{awesome,handraw}（工作树可删，
# .git 永留），本脚本把案例图拍平成桥直接服务的结构：
#   awesome-gpt-image-2/case<N>.jpg   —— awesome 每案例一张，硬链优先
#   handraw-style/s-NNN.webp          —— handraw 是拼图 sheet（如 A_001-016.webp），
#                                        按文件名区间展开为每案例硬链
# 用法：ssh root@<cloud> 'bash -s' < scripts/sync-inspiration-mirror.sh
# 幂等：已存在的文件跳过；上游 git pull 后重跑即可增量补齐。
set -euo pipefail
ROOT=/root/yx-workbench-cloud/data/inspiration-mirror
cd "$ROOT"

[ -d awesome/.git ] && git -C awesome checkout -- . 2>/dev/null || true
[ -d handraw/.git ] && git -C handraw checkout -- . 2>/dev/null || true

mkdir -p awesome-gpt-image-2
cp -al awesome/data/images/case*.jpg awesome-gpt-image-2/ 2>/dev/null \
  || cp awesome/data/images/case*.jpg awesome-gpt-image-2/
echo "awesome flattened: $(ls awesome-gpt-image-2 | wc -l)"

mkdir -p handraw-style
python3 - <<'PYEOF'
import os, re
src = "/root/yx-workbench-cloud/data/inspiration-mirror/handraw/images"
dst = "/root/yx-workbench-cloud/data/inspiration-mirror/handraw-style"
sheets = []
for f in os.listdir(src):
    m = re.match(r"^[A-Z]_(\d+)-(\d+)\.webp$", f)
    if m:
        sheets.append((int(m.group(1)), int(m.group(2)), os.path.join(src, f)))
sheets.sort()
if not sheets:
    raise SystemExit("no sheets found — handraw clone broken?")
made = 0
for n in range(1, max(e for _, e, _ in sheets) + 1):
    hit = next((p for s, e, p in sheets if s <= n <= e), None)
    target = os.path.join(dst, f"s-{n:03d}.webp")
    if hit and not os.path.exists(target):
        try:
            os.link(hit, target)
        except OSError:
            import shutil; shutil.copy2(hit, target)
    made += 1 if hit else 0
print(f"handraw expanded: {made}")
PYEOF
echo "handraw flattened: $(ls handraw-style | wc -l)"
