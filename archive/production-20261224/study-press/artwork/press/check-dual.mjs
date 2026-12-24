// Offline integration: real plugin requests, Fastify routes, SQLite and the CPU worker.
// Temporary user/project, real PDF archive via local JSONL storage.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

import { tmpdir } from 'node:os';
import Fastify from 'fastify';

const [source,dest,top='384'] = process.argv.slice(2);
if (!source || !dest) throw Error('node check-dual.mjs input.png output-directory [top]');
mkdirSync(dest,{recursive:true});
assert.ok(process.env.TEST_SPOOL,'Pass a dedicated worker spool for this test');
const root=mkdtempSync(join(tmpdir(),'yx-dual-'));
Object.assign(process.env,{NODE_ENV:'test',YX_LOCAL_TRUST_BROWSER:'1',YX_STUDIO_ARTWORK:'on',
  YX_PRESS_DIR:process.env.TEST_SPOOL||root,YX_STUDIO_MODEL_TEXT:'on',YX_PRESS_DUAL:'on',YX_DATA_DIR:join(root,'data')});
delete process.env.YX_UPSCALE_URL;
const { registerStudioRoutes }=await import('../../src/studio/routes.ts');
const { previewPrint,queuePress }=await import('../../../../plugins/study-material-design/src/client/studio/print-api.ts');
const {savePressPdfAsset}=await import('../../src/assets/routes.ts');
const {JsonlAssetStore}=await import('../../src/assets/store.ts');
const {FILES_DIR}=await import('../../src/config.ts');
const assets=new JsonlAssetStore(join(root,'assets.jsonl'));
const app=Fastify({bodyLimit:18*1024*1024});
const row={id:'r1',materialId:'banner',status:'pending',quantity:1,assetId:null,specs:{studio:{
  v:1,rev:1,confirmed:true,addedBy:'user',size:{custom:{w:300,h:50,unit:'cm'}},
  values:{title:'研学制版双轨验证'},sources:{},style:'',extra:''}}};
const sheet='/api/projects/p1/studio/sheet';
const projectStore={listMaterials:async()=>[row]};
let archived=0;
app.addHook('onRequest',async req=>{req.user={id:req.headers['x-test-user'] || owner}});
app.setErrorHandler((err,req,reply)=>reply.status(err.status||500).send({message:err.message}));
app.addContentTypeParser('multipart/form-data',{parseAs:'buffer'},(req,body,done)=>done(null,body));
registerStudioRoutes(app,{
  loadProject:async()=>({project:{projectId:'p1'},projectStore}),assertProjectWrite:async()=>{},
  savePressPdf:async(req,meta,bytes)=>{
    assert.equal(bytes.subarray(0,4).toString(),'%PDF'); archived++;
    return savePressPdfAsset(req,assets,null,meta,bytes);
  }
});
const owner='print-check-'+randomUUID();
const send=async(url,opts)=>{
  const request=new Request('http://local'+url,opts);
  const res=await app.inject({url:url.replace(/^\/study/,''),method:'POST',
    headers:Object.fromEntries(request.headers),payload:Buffer.from(await request.arrayBuffer())});
  return new Response(res.rawPayload,{status:res.statusCode});
};
try {
  const target={projectId:'p1',rowId:'r1',revision:1};
  const signal=new AbortController().signal;
  const input=new Blob([readFileSync(source)],{type:'image/png'});
  const preview=()=>previewPrint(target,input,'standard',signal,send);
  const proof=await preview();
  assert.ok(proof.dualPress && !proof.dualPress.reason,JSON.stringify(proof.dualPress));
  console.log(proof.dualPress);
  for (const engine of ['standard','dual-v1']) {
  const started=Date.now();
  const dual=engine==='dual-v1';
  const submit=()=>queuePress(proof,3,signal,send,dual?Number(top):undefined);
  const job=await submit();
  assert.equal(job.engine,dual?engine:undefined);
  assert.equal((await submit()).id,job.id);
  if (Number(top)>0) await assert.rejects(queuePress(proof,3,signal,send,Number(top)-1),/还有任务/);
  const url=sheet+'/items/r1/press/'+job.id+'/';
  console.log('queued',engine,job.id,new Date().toISOString());
  const status=async()=>(await app.inject({url:sheet})).json().items[0].press;
  const deadline=Date.now()+2460000;
  let result=await status();
  while (result.active && Date.now()<deadline ) {
    await sleep(1000);
    result=await status();
  }
  assert.equal(result.state,'ready',result.error);
  assert.equal((await status()).asset.id,result.asset.id);
  const saved = readFileSync(join(FILES_DIR,'uploads-assets',result.asset.id+'.pdf'));
  assert.deepEqual(saved,readFileSync(join(process.env.YX_PRESS_DIR,job.id,'proof.pdf')));
  assert.equal(archived,dual?2:1);
  for (const file of ['proof.pdf','base.jpg',...(dual?['base-8k.png']:[])]) {
    const res=await app.inject({url:url+file});
    assert.equal(res.statusCode,200);
    writeFileSync(resolve(dest,engine+'-'+file),res.rawPayload);
    assert.equal((await app.inject({url:url+file,headers:{'x-test-user':'other'}})).statusCode,404);
  }
  if(!dual) assert.equal((await app.inject({url:url+'base-8k.png'})).statusCode,404);
  console.log(JSON.stringify({engine,elapsed:(Date.now()-started)/1000,result}));
  if(!dual) continue;
  row.specs.studio.rev++;
  assert.equal((await app.inject({url:url+'base-8k.png'})).statusCode,409);
  }
} finally {

  await app.close();
  const {closeOcr}=await import('../../src/studio/compositor/ocr.ts');
  await closeOcr();
}
