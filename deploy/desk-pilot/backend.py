"""Generate only the additive desk layer. Never run against a live service."""
import hashlib
from pathlib import Path
import subprocess
import sys

repo = Path(__file__).resolve().parents[2]
release = 'd1795c8dd55c9707a2b3cbc85b03be38c92285b0'
base = '0fb1f00bd5cb6abfc9246f38177ccbc563320324'
out = Path(sys.argv[1])
out.mkdir(mode=0o700,exist_ok=False)

def source(path,rev=release):
    return subprocess.check_output(['git','-C',repo,'show',rev+':study-mock/server/'+path]).decode()
def verify(text,digest):
    if hashlib.sha256(text.encode()).hexdigest()!=digest:
        raise ValueError('baseline mismatch '+digest)
def write(path,text):
    dest=out/path
    dest.parent.mkdir(parents=True,exist_ok=True)
    dest.write_text(text)
def replace(text,old,new,count=1):
    if text.count(old)!=count: raise ValueError(old)
    return text.replace(old,new)

verify(source('src/app.ts',base),'aeef28dbc0a64056b053d9189faf8f8acf3395484710e43f8c7b73283772e716')
verify(source('src/studio/routes.ts',base),'9dd9878187323df98acb38f1dd1b9f833a496cd04310db2d841e3f83df4d8965')
verify(source('src/studio/prompts.ts',base),'8c2cdfee729060c87c812d204a3c2c1ea79191bd1d57c4818120df254696c852')
service=source('src/studio/service.ts')
verify(service,'c1c68d6184f4eed243e56d7fbaee92af28c36023fb1f7be2819fb1b026bba6ca')
for path in ['src/app.ts','artwork/press/schema.sql']:
    write(path,source(path))
paths=subprocess.check_output(['git','-C',repo,'ls-tree','--name-only','-r',release+':study-mock/server/src/studio/desk']).decode().splitlines()
for name in paths:
    path='src/studio/desk/'+name
    write(path,source(path))
# Reuse exactly the access decision used by the desk. Preserve the stable service and
# prompts in the base image, including the global material catalog.
desk='src/studio/desk/routes.ts'
s=source(desk)
i=s.index('  const path = process.env.YX_DESK_DB')
j=s.index('  const unavailable =',i)
gate=s[i:j]
s=s[:i]+'  const {path,local,pilot,enabled,allowed,tenant} = deskAccess();\n'+s[j:]
write(desk,s+"""
export function deskAccess() {
"""+gate+"""  return {path,local,pilot,enabled,allowed,tenant};
}
""")
write('src/studio/pilot-prompts.ts',source('src/studio/prompts.ts'))
write('src/studio/pilot-service.ts',replace(service,"from './prompts.ts'","from './pilot-prompts.ts'"))
s=source('src/studio/routes.ts')
s=replace(s,'  const capabilities = loadImageCapabilities();',"""  const {allowed, pilot} = deskAccess();
  const promptFor = (req: FastifyRequest) => pilot && allowed(req) ? pilotPrompt : buildStudioPrompt;
  const capabilities = loadImageCapabilities();""")
write('src/studio/routes.ts',"""import { deskAccess } from './desk/routes.ts';
import { buildStudioPrompt as pilotPrompt } from './pilot-service.ts';
"""+replace(s,'buildStudioPrompt(', 'promptFor(req)(',4))
# Do not add the unrelated pending endpoint to this runtime.
path='src/studio/press.ts'
original=source(path,base)
block=original[original.index('  // 与排队、下载使用相同的租户身份。'):original.index('  let composing = false;')]
verify(replace(original,block,''),'16f3bc7029974e704d1f3bc2dc75ed9048723cbc2cda78b5b8647ea794452adb')
write(path,replace(source(path),block,''))
for file in ['worker.py','schema.sql','render.py']:
    path='artwork/press/'+file
    write('worker/'+path,source(path))
