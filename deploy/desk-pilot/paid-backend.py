"""Build only the changed service files from a clean paid release, retaining the frozen pilot adapter."""
from pathlib import Path
import hashlib,subprocess,sys,tempfile
here=Path(__file__).resolve().parent
root=here.parents[1]
out=Path(sys.argv[1]).resolve()
def git(*args):
    return subprocess.check_output(['git','-C',str(root),*args])
prefix='study-mock/server/src/studio/desk/'
if git('status','--porcelain','--',prefix):
    raise ValueError('commit the desk tree first')
out.mkdir(parents=True,exist_ok=False)
with tempfile.TemporaryDirectory() as tmp:
    base=Path(tmp)/'base'
    subprocess.run([sys.executable,here/'backend.py',base],check=True)
    d=out/'src/studio/desk'
    d.mkdir(parents=True)
    files=git('diff','--name-only','162d1d3','HEAD','--',prefix).decode().splitlines()
    for path in files:
        name=path[len(prefix):]
        if not name.endswith('.ts') or '/' in name: raise ValueError('unexpected file: '+name)
        text=git('show','HEAD:'+prefix+name).decode()
        if name=='routes.ts':
            old=(base/'src/studio/desk/routes.ts').read_text()
            a=text.index('  const path = process.env.YX_DESK_DB')
            b=text.index('  const unavailable =',a)
            gate=text[a:b]
            # The local signed trial has a different gate. Only accept the reviewed source
            # and always replace the entire gate with the frozen production adapter.
            approved=git('show','f022815f9c06b2b2c4fec3b4d046d6b155bae94a:'+prefix+name).decode()
            approved=approved[approved.index('  const path = process.env.YX_DESK_DB'):approved.index('  const unavailable =')]
            if approved not in old or (gate != approved and hashlib.sha256(gate.encode()).hexdigest() != "cab10ce486b276e059e1194155e176eddda71dbb0f65af9e8097c6dd45c6db69"):
                raise ValueError('pilot access gate changed')
            text=text[:a]+'  const {path,local,pilot,enabled,allowed,tenant} = deskAccess();\n'+text[b:]+'\nexport function deskAccess() {'+old.split('export function deskAccess() {')[1]
        if 'YX_DESK_LOCAL_SIGNED' in text or 'signedLocal' in text:
            raise ValueError('local trial gate must never be deployed')
        (d/name).write_text(text)
