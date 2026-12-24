"""Rebuild the 4 divergent built-ins for both cohorts. Offline, outside the checkout."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[2]
LOCK = json.loads((ROOT / 'docs/ops/production-recovery-20261224.json').read_text())
LEGACY = 'b27c6e08e5554d4a9b5de60c23cdb17080edf6dc'
NAMES = ('execution-canvas', 'manual', 'deck-studio', 'radar')


def export(ref, relative, dest):
    data = subprocess.check_output(['git', 'archive', ref, '--', relative], cwd=ROOT)
    with tarfile.open(fileobj=io.BytesIO(data)) as source:
        source.extractall(dest, filter='data')


def replay(track, dest):
    dest.mkdir(parents=True, exist_ok=False)
    if track == 'stable':
        export(LOCK['code'], 'services/spawner/test/fixtures/legacy-smooth-drag-patch.ts', dest)
    for name in NAMES:
        ref = LOCK['base'] if track == 'canary' else LOCK['code'] if name == 'radar' else LEGACY
        subdir = 'plugins/study-' + name
        export(ref, subdir, dest)
        plugin = dest / subdir
        subprocess.run(['npm', 'ci', '--offline', '--no-fund', '--no-audit'], cwd=plugin, check=True)
        subprocess.run(['npm', 'run', 'build'], cwd=plugin, check=True)
        if track == 'stable' and name == 'execution-canvas':
            subprocess.run(['node', '--input-type=module', '-e', """
                import {patchSmoothDragJs} from './services/spawner/test/fixtures/legacy-smooth-drag-patch.ts'
                import {readFileSync, writeFileSync} from 'node:fs'
                const path = 'plugins/study-execution-canvas/lib/client.js'
                const out = patchSmoothDragJs(readFileSync(path, 'utf8'))
                if (!out.patched) throw Error('Legacy drag patch did not apply')
                writeFileSync(path, out.code)
            """], cwd=dest, check=True)
        files = LOCK['instances'][track]['builtin']['dsh-study-' + name]['files']
        for path, expected in files.items():
            if hashlib.sha256((plugin / path).read_bytes()).hexdigest() != expected:
                raise SystemExit(f'Mismatch in {track} {name} {path}')
        print('Verified', track, name, ref[:7], len(files), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path, help='new output directory outside this repository')
    base = parser.parse_args().destination.resolve()
    if base.is_relative_to(ROOT):
        parser.error('Choose a directory outside the checkout')
    base.mkdir(parents=True, exist_ok=False)
    for track in ('stable', 'canary'):
        replay(track, base / track)
