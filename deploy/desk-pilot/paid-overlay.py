"""Build the 0.4.14 trial from the hash-checked 0.4.12 overlay. Never runs on a live tree."""
from pathlib import Path
import sys,shutil,subprocess,tempfile
here=Path(__file__).resolve().parent
out=Path(sys.argv[2]).resolve()
# Accept either the frozen base, or exactly the 0.4.12 overlay reconstructed from it.
# The optional third path is the frozen base, not an alternative to verifying the current files.
if len(sys.argv)==4:
 with tempfile.TemporaryDirectory() as temp:
  expected=Path(temp)/'expected'
  subprocess.run([sys.executable,here/'manager.py',sys.argv[3],expected],check=True)
  for f in expected.rglob('*'):
   if f.is_file() and f.read_bytes()!=(Path(sys.argv[1])/f.relative_to(expected)).read_bytes():
    raise ValueError('unexpected 0.4.12 source: '+str(f.relative_to(expected)))
  shutil.copytree(expected,out)
elif len(sys.argv)==3:
 subprocess.run([sys.executable,here/'manager.py',sys.argv[1],out],check=True)
else:
 raise SystemExit('paid-overlay.py source output [frozen-base]')
def replace(path,a,b):
 f=out/'src'/path
 src=f.read_text()
 if src.count(a)!=1: raise ValueError('unexpected source: '+path)
 f.write_text(src.replace(a,b))
shutil.copy(here/'desk-billing.ts',out/'src/platform')
replace('http/app.ts','import { bound, candidate,','import { billingAuth, readBilling } from "../platform/desk-billing.ts";\nimport { bound, candidate,')
replace('http/app.ts','    const configured = config.instances.deskPilot;',"""    const configured = config.instances.deskPilot;
    if(path==='/internal/desk-paid'){
      res.setHeader('cache-control','no-store');
      if(!configured || req.method!=='POST' || !billingAuth(req.headers.authorization,configured,config.instances.platformConfigToken)){
        sendJson(res,404,{});return true;
      }
      try {
        const body=await readJson(req,2048);
        sendJson(res,200,await readBilling(config,pool,configured,body));
      } catch {sendJson(res,503,{})}
      return true;
    }""")
replace('instances/manager.ts','env.YX_PLATFORM_CONFIG_TOKEN = pilot.token;',"""env.YX_PLATFORM_CONFIG_TOKEN = pilot.token;
        const worker=process.env.YX_DESK_WORKER_TOKEN ?? '';
        if(/^[a-f0-9]{64}$/.test(worker) && worker!==pilot.token && worker!==this.instances.platformConfigToken && worker!==process.env.YX_DESK_BILLING_TOKEN){
          env.YX_DESK_WORKER_TOKEN=worker;
        }""")
replace('http/app.ts','version:"0.4.12"','version:"0.4.14"')
replace('platform/desk-pilot.ts','const version = "0.4.12";','const version = "0.4.14";')
replace('platform/desk-pilot.ts','info.version === version;','(info.version === version || info.version === "0.4.13" || info.version === "0.4.12");')
replace('platform/desk-pilot.ts','!reserved(inspectPluginTarball(bytes))','!reserved(inspectPluginTarball(bytes)) || inspectPluginTarball(bytes).version!==version')

replace('platform/desk-pilot.ts','  if (!pin || !common',"""  const worker = env.YX_DESK_WORKER_TOKEN;
  const billing = env.YX_DESK_BILLING_TOKEN;
  if ((worker && (worker===common || worker===token || worker===billing)) ||
      (billing && (billing===common || billing===token))) return null;
  if (!pin || !common""")
