#!/usr/bin/env bash
# 只使用临时文件和虚构配置，不运行 deploy.sh，不接触线上、Docker 或付费服务。
set +x
set -euo pipefail
umask 077
script_dir="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/yx-proof-test.XXXXXXXX")"
cleanup() {
  for file in "$tmp/.env" "$tmp/original" "$tmp/log" "$tmp/link" "$tmp/second"; do
    if [ -e "$file" ] || [ -L "$file" ]; then unlink "$file"; fi
  done
  rmdir "$tmp"
}
trap cleanup EXIT
cd "$tmp"
unset YX_BROWSER_PROOF_KEY YX_A5_BROWSER_PROOF_KEY YX_A5_DISPATCH_SECRET
prepare() { python3 -I -B "$script_dir/prepare-proof-env.py" .env "$@" >log 2>&1; }
assert_private() {
  python3 -I -B -c 'import os, stat; assert stat.S_IMODE(os.stat(".env").st_mode) == 0o600'
  test ! -s log
}
reject() {
  cp .env original
  if prepare "$@"; then echo '预期拒绝错误配置' >&2; exit 1; fi
  cmp -s .env original
  grep -q '^\[proof\]' log
  if grep -Eq '[a-fA-F0-9]{24}|SENSITIVE' log; then echo '错误信息包含配置值' >&2; exit 1; fi
}

# 静态检查入口顺序与基础编排服务名单。绝不调用完整 deploy.sh。
python3 -I -B - "$script_dir" <<'CHECK'
from pathlib import Path
import re
import sys

root = Path(sys.argv[1])
script = (root / "deploy.sh").read_text()
assert script.index('python3 -I -B "$CLOUD_DIR/prepare-proof-env.py" .env') < script.index('mkdir -p /etc/yx')
compose = (root / "docker-compose.yml").read_text()
services = re.split(r"^  ([a-z0-9-]+):\s*$", compose, flags=re.M)
users = {name for name, body in zip(services[1::2], services[2::2]) if "YX_BROWSER_PROOF_KEY" in body}
assert users == {"spawner", "study-backend"}
assert compose.count("YX_BROWSER_PROOF_KEY: ${YX_BROWSER_PROOF_KEY:?") == 2
# 2026-12-21（1-3 评审返修）：A5 密钥只允许出现在总开关 YX_A5_PILOT_ON 的
# 惰性展开（${YX_A5_PILOT_ON:+...}）内部——开关为空时容器拿到全空，密钥不注入；
# 开关为 1 时 :? 硬门槛在 config 期生效。含密钥引用但不带总开关的行是违规。
for var in ("YX_A5_BROWSER_PROOF_KEY", "YX_A5_DISPATCH_SECRET"):
    lines = [l for l in compose.splitlines() if "${" + var in l]
    assert lines, var
    bad = [l.strip()[:80] for l in lines if "YX_A5_PILOT_ON:+" not in l]
    assert not bad, (var, bad)
CHECK
printf 'YX_BROWSER_PROOF_KEY=\n' >.env
prepare
assert_private
grep -Eq '^YX_BROWSER_PROOF_KEY=[a-f0-9]{64}$' .env
[ "$(wc -l < .env)" -eq 1 ]
cp .env original
prepare --a5-pilot
assert_private
grep -qFx -f original .env
echo '通过 部署顺序、共享服务范围、空通用密钥与选择性生成'

# 首次部署只生成通用证明。再次运行保持值、权限与文件内容稳定。
: > .env
chmod 0644 .env
prepare
assert_private
grep -Eq '^YX_BROWSER_PROOF_KEY=[a-f0-9]{64}$' .env
[ "$(wc -l < .env)" -eq 1 ]
cp .env original
chmod 0644 .env
prepare
assert_private
cmp -s .env original
prepare --a5-pilot
assert_private
grep -qFx -f original .env
[ "$(grep -Ec '^YX_(BROWSER_PROOF_KEY|A5_BROWSER_PROOF_KEY|A5_DISPATCH_SECRET)=[a-f0-9]{64}$' .env)" -eq 3 ]
[ "$(cut -d= -f2 .env | sort -u | wc -l)" -eq 3 ]
[ "$(wc -l < .env)" -eq 3 ]
cp .env original
prepare --a5-pilot
cmp -s .env original
echo '通过 通用证明、A5 显式准备、独立随机值、权限与重复运行'

# 现有有效值保留，空白项原位填入。保留其他变量、注释和缺少结尾换行的输入。
long=$(printf '%0128d' 0)
short=$(printf '%064d' 1)
printf 'OTHER=SENSITIVE\nYX_BROWSER_PROOF_KEY="%s" # keep\nYX_A5_BROWSER_PROOF_KEY=\nYX_STUDENT_A5_PAID_PILOT_ON=0' "$long" >.env
prepare --a5-pilot
assert_private
grep -qFx 'OTHER=SENSITIVE' .env
grep -qFx 'YX_STUDENT_A5_PAID_PILOT_ON=0' .env
grep -Eq '^YX_BROWSER_PROOF_KEY="0{128}" # keep$' .env
grep -Eq '^YX_A5_BROWSER_PROOF_KEY=[0-9a-f]{64}$' .env
[ "$(grep -c '^YX_A5_BROWSER_PROOF_KEY=' .env)" -eq 1 ]
echo '通过 已有值与付费开关保持原样、空值补齐'

for bad in "${short:1}" "${long}1" "A${short:1}" 'SENSITIVE' '${SENSITIVE}'; do
  printf 'YX_BROWSER_PROOF_KEY=%s\n' "$bad" > .env
  reject
done
printf 'YX_BROWSER_PROOF_KEY=%s\nexport YX_BROWSER_PROOF_KEY=%s\n' "$short" "$long" >.env
reject
for key in YX_A5_BROWSER_PROOF_KEY YX_A5_DISPATCH_SECRET; do
  printf 'YX_BROWSER_PROOF_KEY=%s\n%s=%s\n' "$short" "$key" "$short" >.env
  reject
  printf '%s=SENSITIVE\n' "$key" >.env
  reject --a5-pilot
done
printf 'YX_A5_BROWSER_PROOF_KEY=%s\nYX_A5_DISPATCH_SECRET=%s\n' "$short" "$short" >.env
reject --a5-pilot
printf 'YX_BROWSER_PROOF_KEY=%s\n' "$short" >.env
YX_BROWSER_PROOF_KEY="$long" reject
ln -s .env link
if python3 -I -B "$script_dir/prepare-proof-env.py" link >log 2>&1; then exit 1; fi
cmp -s .env original
echo '通过 无效、重复、复用、环境冲突、非普通文件拒绝且无泄露'

: >.env
prepare --a5-pilot & first=$!
python3 -I -B "$script_dir/prepare-proof-env.py" .env --a5-pilot >second 2>&1
wait "$first"
assert_private
test ! -s second
[ "$(wc -l < .env)" -eq 3 ]
[ "$(cut -d= -f2 .env | sort -u | wc -l)" -eq 3 ]
echo '通过 并发准备保留一份配置'
