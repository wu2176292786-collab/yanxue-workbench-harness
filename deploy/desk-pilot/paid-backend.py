"""Build only the changed service files from a clean paid release, retaining the frozen pilot adapter."""
from pathlib import Path
import subprocess,sys,tempfile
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
            if gate not in old: raise ValueError('pilot access gate changed')
            text=text[:a]+'  const {path,local,pilot,enabled,allowed,tenant} = deskAccess();\n'+text[b:]+'\nexport function deskAccess() {'+old.split('export function deskAccess() {')[1]
        (d/name).write_text(text)
