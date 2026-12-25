// Runs inside the release-candidate study backend image, with only a local
// offline renderer socket and temporary test data. Never use a production volume.
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '/app/src/app.ts';
import {JsonlProjectStore} from '/app/src/projects/store.ts';
import {JsonlPlanningStore} from '/app/src/planning/store.ts';
import {seedDoc} from '/app/src/planning/model.ts';
import {MemoryAuthStore} from '/app/src/auth/store.ts';
import {LocalStorageDriver} from '/app/src/storage/index.ts';
import {LogSmsSender} from '/app/src/auth/sms.ts';
import {stat} from 'node:fs/promises';

const tenant='t_a5_smoke', instance='inst_a5_smoke';
assert.equal(process.env.YX_STUDENT_A5_DRAFT_TENANT,tenant);
assert.equal(process.env.YX_STUDENT_A5_PILOT_INSTANCE_ID,instance);
assert.notEqual(process.env.YX_STUDENT_A5_PAID_PILOT_ON,'1');
assert.equal((await stat('/run/student-a5/renderer.sock')).isSocket(),true);
const dir=await mkdtemp(join(tmpdir(),'student-a5-smoke-'));
const projectStore=new JsonlProjectStore(join(dir,'projects.jsonl'));
const planningStore=new JsonlPlanningStore(join(dir,'planning.jsonl'));
const app=buildApp({projectStore,planningStore,storage:new LocalStorageDriver(),authStore:new MemoryAuthStore(),
  smsSender:new LogSmsSender(),drivers:{storage:'local',authStore:'memory'}});
function headers(inst=instance){
  const now=Math.floor(Date.now()/1000);
  const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const prefix=encode({alg:'HS256',typ:'JWT'})+'.'+encode({
    iss:'yanxue-spawner',aud:'yanxue-study-backend',sub:tenant,inst,iat:now,nbf:now-1,exp:now+1200,scope:'study:read study:write',
  });
  return {authorization:'Bearer '+prefix+'.'+createHmac('sha256',process.env.TENANT_TOKEN_SECRET).update(prefix).digest('base64url')};
}
const auth=headers();
function call(method,url,payload,override=auth){
  // Simulate the authenticated browser bridge. Bind the exact wire bytes and use a fresh nonce on each request.
  const key = process.env.YX_BROWSER_PROOF_KEY;
  assert.ok(/^[a-f0-9]{64,128}$/.test(key ?? ''));
  assert.ok(key !== process.env.TENANT_TOKEN_SECRET);
  const raw = payload === undefined ? '' : JSON.stringify(payload);
  const type = raw ? 'application/json' : '';
  const stamp = String(Math.floor(Date.now()/1000)), nonce = randomBytes(16).toString('hex');
  const inst = JSON.parse(Buffer.from(override.authorization.split('.')[1], 'base64url')).inst;
  const digest = createHash('sha256').update(raw).digest('hex');
  const mac = createHmac('sha256',key).update(JSON.stringify([
    'study-browser-v1',tenant,inst,method,url,type,stamp,nonce,digest,
  ])).digest('hex');
  return app.inject({method,url,headers:{...override,'x-yx-browser-proof':[stamp,nonce,mac].join('.'),
    ...(type ? {'content-type':type} : {})},...(raw ? {payload:raw} : {})});
}
try{
  const made=await call('POST','/api/projects',{name:'合成项目：一滴水的旅程',school:'仿真小学',theme:'湿地探索',location:'虚构湿地'});
  assert.equal(made.statusCode,201,made.body);
  const project=made.json().project,doc=seedDoc({...project,tenantId:tenant},Date.now());doc.revision=1;
  for(const [key,value] of Object.entries({theme:'湿地探索',grade:'五年级',startDate:'2027-04-16',
      endDate:'2027-04-16',destination:'虚构湿地'}))
    doc.requirements[key]={value,status:'confirmed',source:'user',sourceRef:null,updatedAt:Date.now()};
  const times=['09:00','09:30','10:00','10:30','11:00'];
  doc.itinerary=[{itemId:'meet',day:1,kind:'other',startAt:'08:30',endAt:'08:45',title:'校门集合'},
    ...times.map((startAt,i)=>({itemId:'s'+i,day:1,kind:'course',startAt,endAt:startAt,title:'学习站'+(i+1)}))];
  for(const stage of ['curriculum','proposal'])doc.confirmations[stage]={revision:1,at:Date.now(),stale:false,staleReason:null};
  assert.equal(await planningStore.save(doc,0),true);
  const root='/api/projects/'+project.projectId+'/planning/student-a5';
  assert.equal((await app.inject({method:'GET',url:root+'/draft',headers:auth})).statusCode,404);
  const first=await call('GET',root+'/draft');
  assert.equal(first.statusCode,200,first.body);
  assert.equal(first.json().canRender,true);
  const payload={expectedPlanningRevision:1,expectedDraftRevision:0,
    review:{meetingPoint:'校门',checklist:['铅笔'],safety:['跟紧小组，实验用水不能喝'],scheduleLabels:{},stationIds:times.map((_,i)=>'s'+i)},
    selection:{reflectionPrompts:['还有什么想继续观察？'],stations:times.map((_,i)=>({
      id:'s'+i,title:'观察站'+(i+1),goal:'找到可核对的线索',question:'站点'+(i+1)+'有什么发现？',
      steps:['安静观察','记下一个细节'],evidencePrompt:'画下你看到的一处线索',
      recordPrompts:['我发现了什么？'],illustrationBrief:'无字自然观察插画',
    }))}};
  const saved=await call('PUT',root+'/draft',payload);
  assert.equal(saved.statusCode,200,saved.body);
  const changed=saved.json();
  assert.equal(changed.assessment.ready,true,JSON.stringify(changed.assessment));
  const request={expectedPlanningRevision:changed.planningRevision,expectedDraftRevision:changed.draft.draftRevision,proof:false};
  assert.equal((await call('POST',root+'/render',request,headers('inst_other'))).statusCode,404);
  assert.equal((await call('GET',root+'/art')).statusCode,404); // no paid pilot
  const prepared=await call('POST',root+'/render',request);
  assert.equal(prepared.statusCode,200,prepared.body);
  const {pdfUrl,docxUrl,mode}=prepared.json();
  assert.equal(mode,'final');
  for(const [format,url,magic] of [['PDF',pdfUrl,'%PDF'],['Word',docxUrl,'PK']]){
    const path=url.replace(/^\/study/,'');
    const file=await call('GET',path);
    assert.equal(file.statusCode,200);
    assert.ok(file.rawPayload.toString('latin1',0,magic.length).startsWith(magic));
    assert.equal((await call('GET',path,undefined,headers('inst_other'))).statusCode,404);
    console.log(format, file.rawPayload.length);
  }
  console.log('scoped A5 draft, offline renderer, private PDF and Word verified');
} finally { await app.close(); }
