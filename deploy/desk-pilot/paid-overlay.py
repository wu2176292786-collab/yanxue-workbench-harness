"""Build the 0.4.19 trial from the hash-checked 0.4.12 overlay. Never runs on a live tree."""
from pathlib import Path
import hashlib,sys,shutil,subprocess,tempfile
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
replace('http/app.ts','version:"0.4.12"','version:"0.4.19"')
replace('platform/desk-pilot.ts','const version = "0.4.12";','const version = "0.4.19";')
replace('platform/desk-pilot.ts','info.version === version;','(info.version === version || info.version === "0.4.18" || info.version === "0.4.17" || info.version === "0.4.16" || info.version === "0.4.15" || info.version === "0.4.14" || info.version === "0.4.13" || info.version === "0.4.12");')
replace('platform/desk-pilot.ts','!reserved(inspectPluginTarball(bytes))','!reserved(inspectPluginTarball(bytes)) || inspectPluginTarball(bytes).version!==version')

replace('platform/desk-pilot.ts','  if (!pin || !common',"""  const worker = env.YX_DESK_WORKER_TOKEN;
  const billing = env.YX_DESK_BILLING_TOKEN;
  const review = env.YX_DESK_REVIEW_TOKEN;
  if (review && [worker,billing,common,token].includes(review)) return null;
  if ((worker && (worker===common || worker===token || worker===billing)) ||
      (billing && (billing===common || billing===token))) return null;
  if (!pin || !common""")

shutil.copy(here/'desk-review.ts',out/'src/platform')
replace('http/app.ts','import { billingAuth,', 'import { deskReview,reviewPage } from "../platform/desk-review.ts";\nimport { billingAuth,')
replace('http/app.ts','    if (path === "/admin/plugins/desk-pilot" && method === "POST") {',"""    if(path==='/admin/plugins/desk-review'){
      const admin=await adminUser(req);
      const p=config.instances.deskPilot;
      if(!p||!await bound(pool,p,true))throw new AppError('forbidden');
      if(method==='GET'){sendAdminHtml(res,200,reviewPage);return true}
      if(method!=='POST'||!req.headers.origin)throw new AppError('forbidden');
      assertSameOrigin(req,config);
      const result=await deskReview(config,p,admin.userId,await readJson(req,4096));
      sendJson(res,200,result,{'cache-control':'private, no-store'});return true;
    }
    if (path === "/admin/plugins/desk-pilot" && method === "POST") {""")
# Ingest only records an opaque event identifier for the single pinned pilot key.
ingest=Path(sys.argv[1])/'src/credits/ingest.ts'
if hashlib.sha256(ingest.read_bytes()).hexdigest()!='8de9c54b6577bad657180bece7abf5f9539800b7b95af320ece806027efa7cd9':
 raise ValueError('unexpected credit ingestion version')
(out/'src/credits').mkdir(exist_ok=True)
shutil.copy(ingest,out/'src/credits')
replace('credits/ingest.ts','detail: { streamId: event.streamId, requestedModel:',"""detail: { streamId: event.streamId,
            ...((process.env.YX_DESK_ROTATING==='on'
              ? userId===process.env.YX_INSTANCE_CANARY_USER_ID && !!process.env.YX_DESK_PILOT_INSTANCE
              : event.keyHash===process.env.YX_DESK_GATEWAY_KEY_HASH) && event.idem && /^[a-f0-9]{32}$/.test(event.idem)
              ? {deskEvent:event.idem} : {}), requestedModel:""")
