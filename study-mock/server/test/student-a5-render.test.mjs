process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import fastify from 'fastify';
import {registerStudentA5AuthoringRoutes} from '../src/planning/student-a5/authoring-routes.ts';
import {studentA5Source} from '../src/planning/student-a5/source.ts';
import {draftFromSelection} from '../src/planning/student-a5/content.mjs';
import {decodeA5Pair,studentA5RenderRuntime} from '../src/planning/student-a5/render-runtime.ts';

const hash=b=>createHash('sha256').update(b).digest('hex');
const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(60)]);
const root='/api/projects/p_test/planning/student-a5';
const base={proof:true,expectedPlanningRevision:7,expectedDraftRevision:3};
function fixture(pending=false) {
  const times=['09:00','09:30','10:00','10:30','11:00'];
  const doc={tenantId:'ten',projectId:'p_test',revision:7,requirements:{},budgetItems:[],resources:[],
    confirmations:{curriculum:{stale:false},proposal:{stale:pending}},
    itinerary:[{itemId:'start',day:1,kind:'other',startAt:'08:00',title:'校门集合'},
      ...times.map((startAt,i)=>({itemId:'s'+i,day:1,kind:'course',startAt,title:'学习站'+i}))]};
  for(const [k,value] of Object.entries({theme:'水滴探险',grade:'小学五年级',startDate:'2027-04-16',
      endDate:'2027-04-16',destination:'虚构湿地',contact:'内部老师'}))
    doc.requirements[k]={value,status:'confirmed'};
  const review={tenantId:'ten',projectId:'p_test',planningRevision:7,meetingPoint:'校门',safety:['跟随小组'],
    checklist:['铅笔'],scheduleLabels:{},stationIds:times.map((_,i)=>'s'+i)};
  const selection={reflectionPrompts:['你还想做什么？'],stations:times.map((_,i)=>({
    id:'s'+i,title:'第'+i+'站',goal:'记录特征',question:'第'+i+'站有什么发现？',
    steps:['观察','写一写'],evidencePrompt:'我看见',recordPrompts:['判断依据是？'],illustrationBrief:'无字插画'
  }))};
  const source=studentA5Source(doc,review);
  const draft=draftFromSelection({source,expectedSourceRevision:7,expectedRevision:3,selection});
  return {...doc,studentA5:{review,draft}};
}
function mockPair({draft,proof,assets},change={}) {
  const {sourceRevision,draftRevision,stations}=JSON.parse(draft);
  const pdf=Buffer.from('%PDF-1.7%fixture'),docx=Buffer.from('PK\x03\x04fixture');
  const pages=['cover','guide','checklist','safety','schedule',...stations.flatMap(s=>['task:'+s.id,'record:'+s.id]),
               'group','assessment','reflection','extension','back'].map((key,i)=>{
    const slot=key==='cover'?'cover':key.startsWith('task:')?key.slice(5):null;
    return {key,page:i+1,...(slot&&Object.hasOwn(assets,slot)?{asset:slot}:{})};
  });
  const manifest=Buffer.from(JSON.stringify({schemaVersion:1,widthMm:148,heightMm:210,paper:'A5',pageCount:20,
    pages,mode:proof?'proof':'final',sourceRevision,draftRevision,draftSHA256:hash(draft),
    files:{'handbook.pdf':hash(pdf),'handbook.docx':hash(docx)},
    assets:Object.fromEntries(Object.entries(assets).map(([k,v])=>[k,hash(v)])),...change}));
  return {pdf,docx,manifest};
}
async function setup(t,disabled=false) {
  const directory=await mkdtemp(join(tmpdir(),'test-a5-'));
  const app=fastify();
  t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
  const state={doc:fixture(),directory,available:true,calls:0,assets:{cover:png,s1:png},render:mockPair};
  app.setErrorHandler((e,_req,reply)=>reply.code(e.status??e.statusCode??500).send({code:e.code}));
  app.addHook('preHandler',async req=>{
    if(!req.headers.none)req.tenant={sub:req.headers.tenant??'ten',inst:req.headers.inst??'inst'};
  });
  registerStudentA5AuthoringRoutes(app,{
    pilotTenant:'ten',
    load:async req=>({doc:state.doc,project:{tenantId:req.headers.projecttenant??'ten',projectId:state.doc.projectId}}),
    assertWrite:async req=>{if(req.headers.deny)throw Object.assign(new Error(),{status:403});},
    now:()=>10,store:()=>({}),
    acceptedAssets:async()=>state.assets,
    renderRuntime:disabled?null:{instance:'inst',directory,available:async()=>state.available,
      render:async input=>{state.calls++;return state.render(input);}},
  });
  state.post=(payload=base,headers={})=>app.inject({url:root+'/render',method:'POST',headers,payload});
  state.get=(url,headers={})=>app.inject({url:url.replace(/^\/study\//,'/'),headers});
  return state;
}

test('runtime requires a fixed private socket, instance and pilot; rejects malformed frames',()=>{
  const env={YX_STUDENT_A5_PILOT_INSTANCE_ID:'inst',YX_STUDENT_A5_DRAFT_TENANT:'ten',
             YX_STUDENT_A5_RENDER_SOCKET:'/run/student-a5/renderer.sock'};
  assert.ok(studentA5RenderRuntime(env));
  for(const value of ['https://example.invalid', '/var/run/docker.sock','']) {
    assert.equal(studentA5RenderRuntime({...env,YX_STUDENT_A5_RENDER_SOCKET:value}),null);
  }
  assert.equal(studentA5RenderRuntime({...env,YX_STUDENT_A5_PILOT_INSTANCE_ID:''}),null);
  for(const data of ['','A5R1R','A5R1E','A5R1B','A5R1L','A5R1R'+'0'.repeat(15)])
    assert.throws(()=>decodeA5Pair(Buffer.from(data)));
  const sizes=Buffer.alloc(12);
  for(const i of [0,4,8])sizes.writeUInt32BE(1,i);
  const frame=Buffer.concat([Buffer.from('A5R1R'),sizes,Buffer.from('MPD')]);
  assert.equal(decodeA5Pair(frame).pdf.toString(),'P');
  assert.throws(()=>decodeA5Pair(frame.subarray(0,19)));
  assert.throws(()=>decodeA5Pair(Buffer.concat([frame,Buffer.from('!')])));
});
test('capability hidden without runtime, offline, or outside the signed instance',async t=>{
  const off=await setup(t,true);
  assert.equal((await off.get(root+'/draft')).json().canRender,false);
  assert.equal((await off.post()).statusCode,404);
  const r=await setup(t);
  assert.equal((await r.get(root+'/draft')).json().canRender,true);
  assert.equal((await r.get(root+'/draft',{inst:'elsewhere'})).json().canRender,false);
  r.available=false;
  assert.equal((await r.get(root+'/draft')).json().canRender,false);
  assert.equal((await r.post()).statusCode,503);
  assert.equal(r.calls,0);
});
test('authorizes render and both downloads, does not trust client paths or source',async t=>{
  const r=await setup(t);
  const deny=[{tenant:'wrong'},{inst:'wrong'},{none:'true'},{projecttenant:'other'},{'x-yx-actor':'agent'}];
  for(const headers of deny)assert.equal((await r.post(base,headers)).statusCode,404);
  assert.equal((await r.post(base,{deny:'1'})).statusCode,403);
  for(const patch of [{proof:1},{proof:undefined},{source:'other'},{slot:'s1'},{assets:[]},{file:'x'}])
    assert.equal((await r.post({...base,...patch})).statusCode,422);
  for(const patch of [{expectedPlanningRevision:6},{expectedDraftRevision:4}])
    assert.equal((await r.post({...base,...patch})).statusCode,409);
  assert.equal(r.calls,0);
  r.render=input=>{
    assert.deepEqual(Object.keys(input.assets),['cover','s1']);
    assert.equal(input.draft.toString().includes('内部老师'),false);
    assert.equal(JSON.parse(input.draft).tenantId,undefined);
    return mockPair(input);
  };
  const res=await r.post();
  assert.equal(res.statusCode,200,res.body);
  const data=res.json();
  assert.equal(data.mode,'proof');
  assert.deepEqual((await r.post()).json(),data);
  for(const [format,url] of [['docx',data.docxUrl],['pdf',data.pdfUrl]]){
    assert.match(url,/^\/study\/api\/projects\/p_test\/planning\/student-a5\/files\/[a-f0-9]{64}\/[a-f0-9]{64}\.(pdf|docx)$/);
    const file=await r.get(url);
    assert.equal(file.statusCode,200);
    assert.match(file.headers['content-disposition'],new RegExp('student-a5-proof.'+format));
    assert.equal(file.headers['cache-control'],'private, no-store');
    assert.equal(file.headers['x-content-type-options'],'nosniff');
    for(const headers of deny)assert.equal((await r.get(url,headers)).statusCode,404);
    assert.equal((await r.get(url,{deny:'1'})).statusCode,403);
    assert.equal((await r.get(url.replace('/p_test/','/p_other/'))).statusCode,404);
    assert.equal((await r.get(url.replace(/\/[a-f0-9]{64}\./,'/'+'0'.repeat(64)+'.'))).statusCode,404);
  }
  r.assets={};
  assert.equal((await r.get(data.pdfUrl)).statusCode,404);
});
test('pending projects permit proof only; mismatched critical facts never render',async t=>{
  const r=await setup(t);
  r.doc=fixture(true);
  assert.equal((await r.post({...base,proof:false})).statusCode,422);
  const proof=await r.post();
  assert.equal(proof.statusCode,200,proof.body);
  assert.equal(proof.json().mode,'proof');
  r.doc.studentA5.draft.venue='擅改的地点';
  assert.equal((await r.post()).statusCode,422);
  assert.equal(r.calls,1);
});
test('manifest scope, mode, page/asset map and output hashes are independently verified',async t=>{
  const r=await setup(t);
  for(const patch of [{mode:'final'},{sourceRevision:8},{draftRevision:2},{draftSHA256:'x'},{pages:[]},
                      {assets:{}},{files:{}},{widthMm:210},{pageCount:21}]){
    r.render=input=>mockPair(input,patch);
    assert.equal((await r.post()).statusCode,502);
  }
  r.render=input=>({...mockPair(input),pdf:Buffer.from('%PDF-wrong digest')});
  assert.equal((await r.post()).statusCode,502);
  assert.deepEqual(await readdir(r.directory),[]);
});
test('recheck both source and approved artwork before releasing any links',async t=>{
  for(const edit of [r=>{r.doc.revision++;},r=>{r.doc.studentA5.draft.draftRevision++;},
                     r=>{r.assets={};},r=>{r.doc.studentA5.draft.stations[1].title='另一个标题';}]){
    const r=await setup(t);
    r.render=input=>{edit(r);return mockPair(input);};
    const result=await r.post();
    assert.equal(result.statusCode,409,result.body);
    for(const scope of await readdir(r.directory))assert.deepEqual(await readdir(join(r.directory,scope)),[]);
  }
});
test('no duplicate in-flight render; download rechecks bytes, manifest and current revision',async t=>{
  const r=await setup(t);
  const started=Promise.withResolvers(),finished=Promise.withResolvers();
  r.render=async input=>{started.resolve();await finished.promise;return mockPair(input);};
  const first=r.post({...base,proof:false}).then(x=>x);
  await started.promise;
  assert.equal((await r.post()).statusCode,429);
  finished.resolve();
  const result=await first;
  assert.equal(result.statusCode,200,result.body);
  const {mode,pdfUrl,docxUrl}=result.json();
  assert.equal(mode,'final');
  const scope=(await readdir(r.directory))[0];
  const dir=join(r.directory,scope,pdfUrl.split('/').at(-2));
  await writeFile(join(dir,'handbook.pdf'),'%PDF-changed');
  assert.equal((await r.get(pdfUrl)).statusCode,404);
  assert.equal((await r.get(docxUrl)).statusCode,200);
  r.doc.revision++;
  assert.equal((await r.get(docxUrl)).statusCode,409);
  r.doc.revision--;
  await writeFile(join(dir,'manifest.json'),'{}');
  assert.equal((await r.get(docxUrl)).statusCode,404);
});

test('teacher-only edits retain published pairs, but stale exports and changed content fail closed',async t=>{
  const {carryStudentA5Review}=await import('../src/planning/student-a5/state.ts');
  const r=await setup(t);
  const saved=await r.post({...base,proof:false});
  assert.equal(saved.statusCode,200,saved.body);
  const file=saved.json().pdfUrl;
  for (const revision of [8,9]) {
    const next=structuredClone(r.doc);
    next.revision=revision;
    next.handbooks={teacher:{version:revision}};
    carryStudentA5Review(r.doc,next);
    r.doc=next;
    assert.equal((await r.get(file)).statusCode,200);
    assert.equal((await r.post({...base,proof:false})).statusCode,409);
    const latest=await r.post({...base,expectedPlanningRevision:revision,proof:false});
    assert.equal(latest.statusCode,200,latest.body);
    assert.deepEqual(latest.json(),saved.json());
  }
  const next=structuredClone(r.doc);next.revision++;
  next.itinerary[1].title='修改站点名称';
  carryStudentA5Review(r.doc,next);
  r.doc=next;
  assert.equal((await r.get(file)).statusCode,409);
});
