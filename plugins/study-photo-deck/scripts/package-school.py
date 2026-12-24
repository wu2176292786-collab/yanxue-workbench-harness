"""Build the 0.3.1 proposal overlay on the authenticated 0.3.0 handbook package.

Run npm run build first. Until the handbook client sources land upstream, keep
the exact deployed client and handbook code. Refuse any other baseline.
"""
import gzip, hashlib, io, json, sys, tarfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
old = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(old).hexdigest() != 'b2dc3cdacd413e04e932f406e76ad35bfca25725c3abc0c5a57fd1db2e72b77b':
    raise ValueError('Expected deployed dsh-study-photo-deck 0.3.0')
with tarfile.open(fileobj=io.BytesIO(old)) as archive:
    files = {f.name: archive.extractfile(f).read() for f in archive if f.isfile()}

manifest = json.loads(files['package/package.json'])
manifest['version'] = '0.3.1'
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
rules = part(proposal, '// src/ppt-rules.ts', '// src/school-copy.ts')
rules += part(proposal, '// src/school-copy.ts', '\n// ')
assemble = part(proposal, 'const assembleProjectBrief =', 'async function apply(')
assemble = assemble.replace('const assembleProjectBrief =','const proposalBrief =')
marker = 'const assembleProjectBrief = (snap, handbook, projectName, doc = "proposal") => {'
host = once(host, marker, rules+'\n'+assemble+marker+'\n\tif (doc === "proposal") return proposalBrief(snap, handbook, projectName);')
# Delete unreachable legacy budget assembly as well.
host = once(host, part(host,'\tconst priced = ', '\tif (student) {'), '')
marker = 'if (brief.length < 8) throw new Error("brief 太短了——至少带上年级、目的地和大致安排");'
host = once(host, marker, marker+'\n\t\t\tif (doc === "proposal") return buildFromProject(args.projectId, countOf(args), brief, exec.signal);')
marker = 'const { used, missing } = materials;'
host = once(host, marker, marker+'\n\t\tif (doc === "proposal") focus = schoolText(focus);')
host = once(host, 'expectedRevision: revision,\n\t\t\tpaper', 'expectedRevision: revision,\n\t\t\tprojectFacts: doc === "proposal" ? projectFacts(snap) : undefined,\n\t\t\tpaper')
host = once(host, '）。文件在「PPT工作台」', '）。${r.reviewNotice ?? ""}文件在「PPT工作台」')
host = once(host, '安全/费用等全套章节', '安全/费用说明等章节，校方稿不展示金额')
files[key] = host.encode()
key = 'package/skills/yanxue-photo-deck/SKILL.md'
skill = part((root/key[8:]).read_text(),'## 校方稿核对','## 费用纪律')
files[key] = once(files[key].decode(),'## 费用纪律',skill+'## 费用纪律').encode()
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
