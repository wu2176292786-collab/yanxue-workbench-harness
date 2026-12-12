"""Restore the historical experiment snapshot without running its code."""
import argparse
from hashlib import sha256
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
BASE = "7646e45c18918a0a67aee02b84e28da64fb43a74"


def digest(data):
    return sha256(data).hexdigest()


def restore(dest, source, legacy):
    plan = []
    for line in (ROOT / "experiments/baseline.sha256").read_text().splitlines():
        expected, name = line.split("  ", 1)
        if name.startswith(("deploy/", "runtime-a2/")) != legacy:
            continue
        path = dest / name
        if path.resolve() != path or dest not in path.resolve().parents:
            raise SystemExit(f"拒绝写入非预期路径 {path}")
        if path.exists():
            if not path.is_file() or digest(path.read_bytes()) != expected:
                raise SystemExit(f"保留已改动文件，未执行恢复 {path}")
            continue
        plan.append((path, name, expected))

    for path, name, expected in plan:
        if source:
            data = (source / name).read_bytes()
        else:
            result = subprocess.run(["git", "cat-file", "blob", f"{BASE}:{name}"],
                                    cwd=ROOT, stdout=subprocess.PIPE)
            if result.returncode:
                raise SystemExit(f"需要包含 {BASE} 的 Git 历史，或用 --source 指向解包目录")
            data = result.stdout
        if digest(data) != expected:
            raise SystemExit(f"校验失败 {name}")
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as out:
            out.write(data)
        if name.endswith(".sh"):
            path.chmod(0o755)
    print(f"已恢复 {len(plan)} 个文件，完整文件已跳过")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dest", type=Path, default=ROOT)
    parser.add_argument("--source", type=Path, help="离线归档解包目录")
    parser.add_argument("--legacy", action="store_true", help="仅提取旧版运行时和网关实验")
    args = parser.parse_args()
    target = args.dest.resolve()
    if args.legacy and (target == ROOT or ROOT in target.parents):
        parser.error("用 --dest 指定仓库外的历史实验目录")
    restore(target, args.source, args.legacy)
