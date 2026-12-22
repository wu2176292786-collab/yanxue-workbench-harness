#!/usr/bin/env bash
# 种子供应链自测（PR #30 第二轮评审要求）：在临时 git 克隆上端到端验证
# provision/verify 的关键行为，不触碰当前工作树。
#
#   bash deploy/cloud/seeds/selftest.sh
#
# 覆盖：
#   1. 从零 provision（gitignored 种子全部缺失）→ 28/28 校验通过；
#   2. provision 后工作树必须干净（P1 门禁自锁回归——npm 9 时代 npm install
#      改写 package-lock.json 会让门禁拒绝部署；现在 tsx 装临时目录）；
#   3. wheel 单字节篡改 → provision 整组重下恢复（P2-2，原来死循环）；
#   4. extras 检测：wheelhouse 根文件 / cp313 未知子目录 / .tmp-download /
#      符号链接 全部必须被 verify 检出（P2-3）。
#
# 需要网络（真实下载字体/wheels，约 250MB）；需要 git/curl/unzip/node/python3+pip。

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../.." && pwd)"

fails=0
pass() { echo "ok    $*"; }
bad() { echo "FAIL  $*"; fails=$((fails + 1)); }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "== seeds 自测：克隆仓库到临时目录"
git clone -q --no-local "$REPO_ROOT" "$WORK/repo" 2>/dev/null || git clone -q "$REPO_ROOT" "$WORK/repo"
cd "$WORK/repo"
# 克隆是已提交状态；本自测必须测「工作树当前版本」的脚本（含未提交的改动），
# 否则评审修复在未提交前测的是旧脚本——第一轮实证踩过这个坑：wheel 篡改修不
# 好是旧脚本的既有行为，污染后续断言。
for f in provision.sh verify.sh manifest.txt sources.txt gen-templates-jsonl.mts; do
  cp "$HERE/$f" "$WORK/repo/deploy/cloud/seeds/$f"
done
# 门禁断言只看 git status——覆盖后的脚本与提交一致时树才干净；不一致时
# 仅 seeds 目录的差异是可预期的（这正是「正在测试未提交修复」的形态），
# 干净断言只针对 seeds 之外的污染（package-lock.json 等）。
# 克隆处于 detached/本地分支状态无所谓——provision 不依赖 git。

echo "== 1. 从零 provision（下载约 250MB，需要一两分钟）"
if bash deploy/cloud/seeds/provision.sh "$WORK/repo" > "$WORK/prov1.log" 2>&1; then
  pass "从零 provision rc=0"
else
  bad "从零 provision rc!=0（见 $WORK/prov1.log）"
  tail -5 "$WORK/prov1.log" | sed 's/^/      /'
fi

echo "== 2. provision 后工作树必须干净（npm 版本无关）"
# 剔除 seeds 目录自身的差异（未提交修复被覆盖进克隆，见上文）；其余任何
# 污染（尤其 package-lock.json）都是 P1 门禁自锁回归。
status="$(git status --porcelain | grep -v 'deploy/cloud/seeds/' || true)"
if [ -z "$status" ]; then
  pass "provision 后 git status 干净（无 lockfile 污染）"
else
  bad "provision 后工作树被污染：$(echo "$status" | head -3 | tr '\n' ' ')"
fi

echo "== 3. wheel 单字节篡改 → provision 整组重下恢复"
wheel="study-mock/server/artwork/wheelhouse/cp311/urllib3-2.8.1-py3-none-any.whl"
if [ -f "$wheel" ]; then
  orig_hash="$(sha256sum "$wheel" | cut -d' ' -f1)"
  printf 'x' | dd of="$wheel" bs=1 seek=500 conv=notrunc 2>/dev/null
  if bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1; then
    bad "wheel 篡改未被 verify 检出"
  else
    pass "wheel 篡改被 verify 检出"
  fi
  if bash deploy/cloud/seeds/provision.sh "$WORK/repo" > "$WORK/prov2.log" 2>&1; then
    new_hash="$(sha256sum "$wheel" | cut -d' ' -f1)"
    if [ "$new_hash" = "$orig_hash" ]; then
      pass "wheel 篡改后 provision 整组重下恢复（哈希复原）"
    else
      bad "provision rc=0 但 wheel 哈希未复原"
    fi
  else
    bad "wheel 篡改后 provision rc!=0（见 $WORK/prov2.log）"
  fi
else
  bad "测试 wheel 不存在（provision 未完成？）"
fi

echo "== 4. extras 检测（四处盲区注入）"
extra_fail=0
# 4a. wheelhouse 根目录多余文件
touch study-mock/server/artwork/wheelhouse/root-extra.txt
bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1 && extra_fail=1
rm study-mock/server/artwork/wheelhouse/root-extra.txt
[ "$extra_fail" = 0 ] && pass "wheelhouse 根多余文件被检出" || bad "wheelhouse 根多余文件未检出"

# 4b. 未知子目录 cp313
mkdir -p study-mock/server/artwork/wheelhouse/cp313
echo x > study-mock/server/artwork/wheelhouse/cp313/extra.whl
bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1 && extra_fail=1 || true
if bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1; then
  bad "cp313 未知子目录多余文件未检出"
else
  pass "cp313 未知子目录多余文件被检出"
fi
rm -rf study-mock/server/artwork/wheelhouse/cp313

# 4c. cp311/.tmp-download（wheelhouse 下无豁免——进镜像）
mkdir -p study-mock/server/artwork/wheelhouse/cp311/.tmp-download
echo x > study-mock/server/artwork/wheelhouse/cp311/.tmp-download/extra.bin
if bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1; then
  bad "wheelhouse/.tmp-download 多余文件未检出"
else
  pass "wheelhouse/.tmp-download 多余文件被检出"
fi
rm -rf study-mock/server/artwork/wheelhouse/cp311/.tmp-download

# 4d. 字体目录符号链接
ln -s /etc/hosts study-mock/server/fonts/extra-link.otf
if bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1; then
  bad "fonts 符号链接未检出"
else
  pass "fonts 符号链接被检出"
fi
rm study-mock/server/fonts/extra-link.otf

# 4e. fonts/.tmp-download 豁免成立（构建期 rm 清理、不进镜像，评审确认可豁免）
mkdir -p study-mock/server/fonts/.tmp-download
echo x > study-mock/server/fonts/.tmp-download/partial.bin
if bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1; then
  pass "fonts/.tmp-download 豁免符合设计（构建期清除，不进镜像）"
else
  bad "fonts/.tmp-download 豁免失效——检查 Dockerfile 清理语义是否变化"
fi
rm -rf study-mock/server/fonts/.tmp-download

# 收尾：全部清理后必须回到 28/28
if bash deploy/cloud/seeds/verify.sh "$WORK/repo" >/dev/null 2>&1; then
  pass "清理后 verify 回到 28/28"
else
  bad "清理后 verify 仍失败"
fi

echo
if [ "$fails" -gt 0 ]; then
  echo "seeds 自测：$fails 项失败" >&2
  exit 1
fi
echo "seeds 自测：全部通过（从零 provision/树干净/wheel 修复/extras 四盲区+豁免）"
