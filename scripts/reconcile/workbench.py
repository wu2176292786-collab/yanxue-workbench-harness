"""Export a fresh, offline harness build context for one production cohort. Never deploy."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[2]


def prepare(variant, dest):
    paths = ['deploy/images/harness', 'deploy/profiles/study-lite', 'runtime',
             'services/spawner/scripts', 'plugins', 'template-refs',
             'study-mock/server/src/image-model-capabilities.json', 'scripts/reconcile/inputs']
    dest.mkdir(exist_ok=False, parents=True)
    archive = subprocess.check_output(['git', 'archive', 'HEAD', '--', *paths], cwd=ROOT)
    with tarfile.open(fileobj=io.BytesIO(archive)) as source:
        source.extractall(dest, filter='data')
    profile = dest / 'deploy/profiles/study-lite'
    package = profile / 'package.json'
    sizes = dest / 'study-mock/server/src/image-model-capabilities.json'
    inputs = dest / 'scripts/reconcile/inputs'
    if variant == 'stable':
        shutil.copyfile(inputs / 'stable-profile.json', package)
        shutil.copyfile(inputs / 'stable-image-capabilities.json', sizes)
        lock = profile / 'pnpm-lock.yaml'
        contents = lock.read_text()
        for plugin in ('learning', 'photo-deck'):
            contents, hits = re.subn(
                rf'^      dsh-study-{plugin}:\n(?:        [^\n]+\n){{2}}', '', contents, flags=re.M)
            if hits != 1:
                raise ValueError('Unexpected lockfile layout for ' + plugin)
        lock.write_text(contents)
    meta = json.loads(package.read_text())
    bundles = set(meta['dsh']['profile']['bundles'])
    for plugin in ('dsh-study-learning', 'dsh-study-photo-deck'):
        expected = variant == 'canary'
        if any(present != expected for present in
               (plugin in bundles, plugin in meta['dependencies'], plugin in (profile / 'pnpm-lock.yaml').read_text())):
            raise ValueError('Wrong cohort for ' + plugin)
    size_count = sum('size2k' in a for a in json.loads(sizes.read_text())['aspects'])
    if size_count != (12 if variant == 'stable' else 0):
        raise ValueError('Unexpected image sizes')
    print(variant, 'profile', hashlib.sha256(package.read_bytes()).hexdigest(), 'size2k', size_count)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('variant', choices=('stable', 'canary'))
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    prepare(args.variant, args.directory)
