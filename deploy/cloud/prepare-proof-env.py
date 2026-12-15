#!/usr/bin/env python3
"""为已有 Compose 环境文件准备浏览器证明密钥。仅 --a5-pilot 补齐 A5 密钥。"""

import fcntl
import os
import re
import secrets
import stat
import sys
import tempfile
from pathlib import Path


KEYS = ("YX_BROWSER_PROOF_KEY", "YX_A5_BROWSER_PROOF_KEY", "YX_A5_DISPATCH_SECRET")
KEY_NAME = re.compile(r"^\s*(?:export\s+)?(" + "|".join(KEYS) + r")\b")
# 只接收单行字面量，不 source 文件，也不对密钥做环境插值。
ASSIGNMENT = re.compile(r'''\s*=\s*(["']?)([0-9a-f]*)\1(?:\s+#.*)?\s*''')


class InvalidConfig(Exception):
    pass


def prepare(text, pilot):
    bom = "\ufeff" if text.startswith("\ufeff") else ""
    lines = text[len(bom):].splitlines(keepends=True)
    positions, values = {}, {}
    for i, line in enumerate(lines):
        match = KEY_NAME.match(line)
        if not match:
            continue
        key = match[1]
        if key in positions:
            raise InvalidConfig(f"{key} 重复配置，请只保留一项")
        positions[key] = i
        assignment = ASSIGNMENT.fullmatch(line[match.end():])
        if not assignment or (assignment[2] and not 64 <= len(assignment[2]) <= 128):
            raise InvalidConfig(f"{key} 必须是 64–128 位小写十六进制字面量")
        if assignment[2]:
            values[key] = assignment[2]

    # Compose 优先读取导出的环境变量，不能让实际值偏离已验证的 .env。
    for key in KEYS:
        if key in os.environ and os.environ[key] != values.get(key):
            raise InvalidConfig(f"{key} 存在环境变量覆盖，请先取消导出")
    if len(set(values.values())) != len(values):
        raise InvalidConfig("工作台证明、A5 证明和 A5 调度密钥必须各自独立")

    for key in (KEYS if pilot else KEYS[:1]):
        if key in values:
            continue
        value = secrets.token_hex(32)
        if value in values.values():
            raise InvalidConfig("生成的密钥重复，请重试")
        values[key] = value
        entry = f"{key}={value}\n"
        if key in positions:  # 空白占位符原位填入，已有非空值和其他配置原样保留。
            lines[positions[key]] = entry
        else:
            if lines and not lines[-1].endswith("\n"):
                lines.append("\n")
            lines.append(entry)
    return bom + "".join(lines)


def update(path, pilot):
    # 锁目录，使并发初始化在原子替换 .env 后仍使用同一把锁。
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "r", encoding="utf-8", newline="") as src:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
                raise InvalidConfig("请使用当前用户单独持有的普通 .env 文件")
            original = src.read()
            updated = prepare(original, pilot)
            if original == updated:
                if stat.S_IMODE(info.st_mode) != 0o600:
                    os.fchmod(fd, 0o600)
                return
            with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".env.proof-", delete=False) as temp:
                try:
                    os.fchmod(temp.fileno(), 0o600)
                    temp.write(updated.encode("utf-8"))
                    temp.flush()
                    os.fsync(temp.fileno())
                    os.replace(temp.name, path)
                finally:
                    Path(temp.name).unlink(missing_ok=True)
    finally:
        os.close(directory)


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3) or (len(sys.argv) == 3 and sys.argv[2] != "--a5-pilot"):
        sys.exit("用法：python3 -I -B prepare-proof-env.py .env [--a5-pilot]")
    try:
        update(Path(sys.argv[1]), len(sys.argv) == 3)
    except InvalidConfig as error:
        sys.exit(f"[proof] {error}")
    except (OSError, UnicodeError):
        sys.exit("[proof] 无法准备密钥，请核对 .env 的文件类型、编码、属主和读写权限")
