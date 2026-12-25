"""Prepare an overlay directory, verifying the exact pre-change sources before patching."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

here=Path(__file__).resolve().parent
repo=here.parents[1]
src=Path(sys.argv[1])
out=Path(sys.argv[2]).resolve()
out.mkdir(mode=0o700,exist_ok=False)
for name,expected in json.loads((here/'manager-sha.json').read_text()).items():
    raw=(src/name).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=expected:
        raise ValueError('unexpected manager version: '+name)
    (out/name).parent.mkdir(parents=True,exist_ok=True)
    (out/name).write_bytes(raw)
subprocess.run(['git','apply','--unidiff-zero',str(here/'manager.patch')],cwd=out,check=True)
directory=out/'src/platform'
directory.mkdir()
shutil.copy(here/'desk-pilot.ts',directory/'desk-pilot.ts')
parser=repo/'services/spawner/src/platform/plugin-package.ts'
if subprocess.check_output(['git','hash-object',parser]).strip()!=b'2fe57a006e3a16d3017c05aac40074b0d0c44540':
    raise ValueError('unexpected pilot validator version')
shutil.copy(parser,directory/'desk-package.ts')
