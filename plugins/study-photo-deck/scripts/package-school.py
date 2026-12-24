"""Build the 0.3.3 proposal overlay on the authenticated 0.3.2 handbook package.

Run npm run build first. Until the handbook client sources land upstream, keep
the exact deployed client and handbook code. Refuse any other baseline.
"""
import gzip, hashlib, io, json, sys, tarfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
old = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(old).hexdigest() != '72f723f70e290ec3f12f26057a9ddb5b9d6757b5ca8bd4160dbf4a23f99eca69':
    raise ValueError('Expected deployed dsh-study-photo-deck 0.3.2')
with tarfile.open(fileobj=io.BytesIO(old)) as archive:
    files = {f.name: archive.extractfile(f).read() for f in archive if f.isfile()}

manifest = json.loads(files['package/package.json'])
manifest['version'] = '0.3.3'
files['package/package.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2)+'\n').encode()

def part(s, start, end):
    i = s.index(start)
    return s[i:s.index(end, i+len(start))]

def once(s, a, b):
    if s.count(a) != 1:
        raise ValueError('Unexpected bundle shape: '+a[:50])
    return s.replace(a, b)

# Keep the existing document selector and paper handling in every tool.
key = 'package/lib/index.js'
host = files[key].decode()
proposal = (root/'lib/index.js').read_text()
# 0.3.2 already ships proposalBrief and all document routing. Replace only
# the shared school-copy section. No rewrites of the handbook, client or skill.
start = '// src/school-copy.ts'
updated = part(proposal, start, '\n// ')
if 'function priceReason(' not in updated or 'function projectFacts(' not in updated:
    raise ValueError('Missing price classifier or project facts. Run npm run build first.')
previous = part(host, start, 'const proposalBrief =')
files[key] = once(host, previous, updated+'\n').encode()
output = io.BytesIO()
with gzip.GzipFile(fileobj=output, mode='wb', mtime=0) as gz:
    with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for name, data in sorted(files.items()):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
out = Path(sys.argv[2])
out.write_bytes(output.getvalue())
print(hashlib.sha256(out.read_bytes()).hexdigest(), out.name)
