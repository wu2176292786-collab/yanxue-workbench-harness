"""Offline checks for the Dec 24 recovery snapshot. No live endpoints or writes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
LOCK = json.loads((ROOT / 'docs/ops/production-recovery-20261224.json').read_text())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None


def check(root, expected, label):
    bad = []
    for name, value in expected.items():
        path = root / name
        if value is None:
            if path.exists() or path.is_symlink():
                bad.append(name)
        elif digest(path) != value.removeprefix('sha256:'):
            bad.append(name)
    if bad:
        raise SystemExit(f'{label}: unexpected differences in {bad}')
    print(label, len(expected), 'OK')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, help='second checkout of the archive branch')
    parser.add_argument('--models', action='store_true', help='also check locally staged weights')
    parser.add_argument('--material', type=Path, help='rebuilt 0.4.10 tgz')
    stage = parser.add_mutually_exclusive_group()
    stage.add_argument('--phase3b', action='store_true', help='also check the Docker volume verification fix')
    stage.add_argument('--phase3', action='store_true', help='check only the reviewed stage 3 overrides against the recovery baseline')
    args = parser.parse_args()
    overrides = {}
    if args.phase3 or args.phase3b:
        overrides = json.loads((ROOT / 'docs/ops/phase3-guard.json').read_text())['sourceSha256']
        if set(overrides) != {
            'services/spawner/src/instances/manager.ts',
            'study-mock/server/src/studio/press.ts',
            'plugins/study-photo-deck/server/workspace.ts',
            'services/docker-api-proxy/src/shapes.ts',
            'services/docker-api-proxy/src/validate.ts',
        }:
            raise SystemExit('Unexpected phase 3 override list')
        if args.phase3b:
            path = 'services/spawner/src/instances/docker-runtime.ts'
            extra = json.loads((ROOT / 'docs/ops/phase3-recovery.json').read_text())['sourceSha256']
            if set(extra) != {path}:
                raise SystemExit('Unexpected phase 3b override list')
            overrides.update(extra)
        check(ROOT, overrides, 'phase3b' if args.phase3b else 'phase3')
    for label, group in LOCK['sourceSets'].items():
        expected = dict(group['observed'])
        expected.update(group['candidateExceptions'])
        for name in expected:
            key = str(Path(group['root']) / name)
            if key in overrides:
                expected[name] = overrides[key]
        check(ROOT / group['root'], expected, label)
    if args.archive:
        archive = args.archive.resolve()
        head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=archive, text=True).strip()
        if head != LOCK['archive']:
            raise SystemExit('Wrong archive revision')
        base = archive / 'archive/production-20261224'
        lines = subprocess.check_output(
            ['git', 'show', 'HEAD:archive/production-20261224/SHA256SUMS'],
            cwd=archive, text=True).splitlines()
        files = {name: value for value, name in (line.split('  ', 1) for line in lines)}
        if len(files) != 306:
            raise SystemExit('Incomplete archive manifest')
        check(base, files, 'archive')
    if args.models:
        check(ROOT / 'study-mock/server/artwork/press/models', LOCK['pressModels'], 'models')
    if args.material:
        key = 'dsh-study-material-design'
        expected = next(p['sha256'] for p in LOCK['packages'] if p['name'] == key and p['version'] == '0.4.10')
        check(args.material.parent, {args.material.name: expected}, 'material')
    print('Optional checks omitted:', [k for k, v in vars(args).items() if not v])


if __name__ == '__main__':
    main()
