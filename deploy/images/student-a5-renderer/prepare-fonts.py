"""Fetch pinned, unmodified official Noto Sans CJK SC build inputs."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory', type=Path)
target = parser.parse_args().directory
sources = json.loads((root / 'fonts-sources.json').read_text())
hashes = dict(line.split()[::-1] for line in (root / 'fonts.sha256').read_text().splitlines())
for name, blob in sources.items():
    link = 'https://api.github.com/repos/notofonts/noto-cjk/git/blobs/' + blob
    data = subprocess.check_output(['curl', '-fsSL', '--proto', '=https', '--max-time', '40', '--retry-all-errors', '--retry', '2',
                                    '-H', 'Accept: application/vnd.github.raw+json', link])
    if data.startswith(b'{'):
        data = base64.b64decode(json.loads(data)['content'])
    if hashlib.sha256(data).hexdigest() != hashes[name]:
        raise SystemExit('SHA-256 mismatch: ' + name)
    (target / name).write_bytes(data)
