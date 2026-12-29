process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createStudentA5PaidGateway} from '../src/student-a5/delivery/paid-gateway-client.ts';
import {verifyStudentA5BrowserProof} from '../src/student-a5/delivery/browser-proof.ts';
import {issueStudentA5BrowserProof,studentA5ProjectId} from '../../../services/spawner/src/proxy/student-a5-browser-proof.ts';
import {verifyA5Dispatch} from '../../../services/gateway-front/src/student-a5-paid.ts';

test('browser proof is bound to the current authorized tenant, instance, project and exact generate request',()=>{
  const path='/study/api/projects/p_real-project/planning/student-a5/art/generate';
  assert.equal(studentA5ProjectId(path),'p_real-project');
  assert.equal(studentA5ProjectId(path+'?extra=1'),null);
  const ctx={secret:'a'.repeat(64),tenant:'t_owner',instance:'inst_one',project:'p_real-project',
    now:Date.now(),body:{expectedPlanningRevision:3,expectedDraftRevision:2,slot:'cover',attempt:0}};
  const bytes=Buffer.from(JSON.stringify(ctx.body));
  ctx.digest=createHash('sha256').update(bytes).digest('hex');
  const token=issueStudentA5BrowserProof(ctx.secret,ctx.tenant,ctx.instance,ctx.project,bytes,ctx.now);
  assert.equal(verifyStudentA5BrowserProof({...ctx,token}),true);
  for (const tweak of [{project:'p_other'},{tenant:'t_other'},{instance:'inst_two'},
    {digest:createHash('sha256').update(JSON.stringify({...ctx.body,attempt:1})).digest('hex')},
    {digest:undefined},{now:ctx.now+76_000}])
    assert.equal(verifyStudentA5BrowserProof({...ctx,token,...tweak}),false);
});

test('student A5 client signs exact single-image request; a timeout does not submit again',async()=>{
  const now=Date.now(), config={base:'http://gateway-front:4000/v1',virtualKey:'sk-fixture-authorized-tenant',dispatchKey:'b'.repeat(64)};
  const attempt=createHash('sha256').update('one').digest('hex'), calls=[];
  let submit=0;
  const fetcher=async(url,init)=>{
    calls.push([url,init.method]);
    if(init.method==='POST'){
      submit++;
      const body=Buffer.from(init.body);
      assert.equal(JSON.parse(body.toString()).size,'1024x1536');
      assert.equal(verifyA5Dispatch({secret:config.dispatchKey,stamp:init.headers['x-yx-a5-time'],signature:init.headers['x-yx-a5-dispatch'],
        attempt,key:config.virtualKey,body,now}),true);
      throw new Error('dropped response');
    }
    return new Response('{"state":"pending"}',{status:202,headers:{'content-type':'application/json'}});
  };
  assert.equal(createStudentA5PaidGateway({...config,base:'https://other.example'},fetcher),null);
  const gateway=createStudentA5PaidGateway(config,fetcher,()=>now);
  assert.deepEqual(await gateway.submit(attempt,{aspect:'2:3',prompt:'无字封面'}),{state:'pending'});
  assert.deepEqual(await gateway.lookup(attempt),{state:'pending'});
  assert.equal(submit,1);
  assert.match(calls[1][0],new RegExp('/paid-result\\?key='+attempt+'$'));
});

test('student A5 dispatch uses the exact model price and sufficient balance',async()=>{
  const {currentStudentA5Quote}=await import('../../../services/spawner/src/proxy/student-a5-browser-proof.ts');
  const p={imageModels:[{model:'gpt-image-2.6-flare',creditsPerImage:1.25},{model:'gpt-image-2.6-sunburst',creditsPerImage:10}]};
  assert.deepEqual(currentStudentA5Quote(p,{availableCredits:1.249999}),{priceMinor:1250000,affordable:false});
  assert.deepEqual(currentStudentA5Quote(p,{availableCredits:1.25}),{priceMinor:1250000,affordable:true});
  assert.equal(currentStudentA5Quote({imageModels:[p.imageModels[1]]},{availableCredits:99}),null);
  assert.equal(currentStudentA5Quote({imageModels:[p.imageModels[0],p.imageModels[0]]},{availableCredits:99}),null);
});

test('paid route needs the scoped browser proof; refresh and recovery never dispatch',async()=>{
  const [{default:fastify},{registerStudentA5PaidRoutes},{draftFromSelection}] = await Promise.all([
    import('fastify'),import('../src/student-a5/delivery/paid-routes.ts'),
    import('../src/planning/student-a5/content.mjs'),
  ]);
  const field=value=>({value,status:'confirmed'});
  const stations=Array.from({length:5},(_,i)=>({id:'c'+i,title:'观察站'+i,goal:'找到观察线索',
    question:'站点'+i+'的线索是什么？',steps:['仔细看','写下记录'],evidencePrompt:'画出一个线索',
    recordPrompts:['我的发现'],illustrationBrief:'无字观察插画'}));
  const schedule=[{time:'08:30',activity:'校门集合'},...stations.map((s,i)=>({time:'0'+(i+9<10?i+9:'0')+':00',activity:s.title}))];
  for(let i=1;i<schedule.length;i++)schedule[i].time=String(i+8).padStart(2,'0')+':00';
  const facts={projectId:'p_test',sourceRevision:7,title:'湿地探索',grade:'五年级',date:'2027-04-16',venue:'湿地公园',
    checklist:['带铅笔'],safety:['跟紧小组'],schedule,pending:[]};
  const source={...facts,meetingPoint:'校门',stationIds:stations.map(s=>s.id),
    confirmed:{date:true,venue:true,meetingPoint:true,safety:true}};
  const draft={...draftFromSelection({source,expectedSourceRevision:7,expectedRevision:0,selection:{stations,reflectionPrompts:['你最想研究什么？']}}),draftRevision:1};
  const doc={projectId:facts.projectId,tenantId:'t_pilot',revision:7,
    requirements:{theme:field(facts.title),grade:field(facts.grade),startDate:field(facts.date),endDate:field(facts.date),destination:field(facts.venue)},
    confirmations:{curriculum:{stale:false},proposal:{stale:false}},resources:[],budgetItems:[],
    itinerary:schedule.map((s,i)=>({itemId:i===0?'meet':stations[i-1].id,startAt:s.time,title:s.activity,day:1,kind:i===0?'other':'course'})),
    studentA5:{draft,review:{projectId:'p_test',tenantId:'t_pilot',planningRevision:7,
      meetingPoint:'校门',checklist:facts.checklist,safety:facts.safety,scheduleLabels:{},stationIds:source.stationIds}}};
  const app=fastify();let dispatch=0, lookups=0;const decisions=[];
  const proofKey='c'.repeat(64), now=Date.now(), endpoint='/api/projects/p_test/planning/student-a5/art';
  // 与生产 app.ts 相同的内容解析器：证明验证绑定的是原始请求体字节。
  const {rememberBody}=await import('../src/browser-proof.ts');
  app.addContentTypeParser('application/json',{parseAs:'string'},(req,body,done)=>{
    rememberBody(req,body);
    const text=typeof body==='string'?body:body.toString('utf8');
    if(!text.trim()){done(null,{});return;}
    try{done(null,JSON.parse(text));}catch{done(new Error('bad json'));}
  });
  app.addHook('preHandler',async req=>{req.tenant={sub:req.headers['x-test-tenant']??'t_pilot',inst:'inst_pilot'}});
  app.setErrorHandler((e,_req,reply)=>reply.code(e.status ?? e.statusCode ?? 500).send({code:e.code,message:e.message}));
  registerStudentA5PaidRoutes(app,{tenant:'t_pilot',instance:'inst_pilot',browserProofKey:proofKey,now:()=>now,
    load:async()=>({doc,project:{tenantId:'t_pilot'}}),assertWrite:async()=>{},
    jobs:{
      available:async()=>true,status:()=>[],generate:()=>{dispatch++;return {state:'pending'}},
      reconcile:()=>{lookups++;return {state:'pending'}},decide:(_s,_p,d)=>{decisions.push(d);return {};},image:()=>null,
    }});
  try {
    const payload={expectedPlanningRevision:7,expectedDraftRevision:1,slot:'cover',expectedAttempt:0,expectedPriceMinor:1250000};
    const proof=issueStudentA5BrowserProof(proofKey,'t_pilot','inst_pilot','p_test',Buffer.from(JSON.stringify(payload)),now);
    const headers={'x-yx-a5-browser-proof':proof};
    assert.equal((await app.inject({method:'POST',url:endpoint+'/generate',payload})).statusCode,403);
    assert.equal((await app.inject({method:'POST',url:endpoint+'/generate',headers,payload:{...payload,slot:'c0'}})).statusCode,403);
    assert.equal((await app.inject({method:'POST',url:endpoint+'/generate',headers:{...headers,'x-test-tenant':'other'},payload})).statusCode,404);
    assert.equal((await app.inject({method:'POST',url:endpoint+'/generate',headers,payload:{...payload,prompt:'untrusted'}})).statusCode,422);
    assert.equal(dispatch,0);
    const good=await app.inject({method:'POST',url:endpoint+'/generate',headers,payload});
    assert.equal(good.statusCode,200,good.body);
    // 紧凑 JSON 和带缩进的 pretty JSON 语义相同但字节不同：证明必须绑定原始字节——
    // pretty 版本用同一证明必须被拒；按 pretty 字节签发的证明则必须通过。
    const pretty=JSON.stringify(payload,null,2);
    assert.notEqual(pretty,JSON.stringify(payload));
    const wrongBytes=await app.inject({method:'POST',url:endpoint+'/generate',headers:{...headers,'content-type':'application/json'},payload:pretty});
    assert.equal(wrongBytes.statusCode,403,'语义相同但字节不同的请求不能用同一证明');
    const prettyProof=issueStudentA5BrowserProof(proofKey,'t_pilot','inst_pilot','p_test',Buffer.from(pretty),now);
    const prettyGood=await app.inject({method:'POST',url:endpoint+'/generate',headers:{'x-yx-a5-browser-proof':prettyProof,'content-type':'application/json'},payload:pretty});
    assert.equal(prettyGood.statusCode,200,'按 pretty 字节签发的证明可以通过');
    assert.equal((await app.inject({url:endpoint})).statusCode,200);
    assert.equal((await app.inject({method:'POST',url:endpoint+'/reconcile',payload:{expectedPlanningRevision:7,expectedDraftRevision:1,slot:'cover'}})).statusCode,200);
    const skip={expectedPlanningRevision:7,expectedDraftRevision:1,slot:'cover',choice:'skip-pending',expectedAttempt:1};
    const decide=(payload,headers)=>app.inject({method:'POST',url:endpoint+'/decision',payload,headers});
    for(const patch of [{digest:'1'.repeat(64)},{expectedAttempt:0},{expectedAttempt:4},{expectedAttempt:'1'},
      {choice:'omit'},{skipArt:true},{rejectedReason:'staging'}])
      assert.equal((await decide({...skip,...patch})).statusCode,422);
    assert.equal((await decide({...skip,expectedDraftRevision:0})).statusCode,409);
    assert.equal((await decide(skip,{'x-yx-actor':'agent'})).statusCode,404);
    assert.equal((await decide(skip,{'x-test-tenant':'other'})).statusCode,404);
    assert.equal((await decide(skip)).statusCode,200);
    assert.deepEqual(decisions,[{choice:'skip-pending',expectedAttempt:1}]);
    assert.equal(dispatch,2,'紧凑 JSON、pretty JSON 各一次成功生成；字节不符的那次没到派发');
    assert.equal(lookups,1);
    const {acceptedStudentA5Assets}=await import('../src/student-a5/delivery/approved-art.ts');
    const png=Buffer.alloc(60,1), digest=createHash('sha256').update(png).digest('hex');
    const reviewed={slot:'cover',state:'accepted',digest};
    const reader={status:()=>[reviewed],image:()=>png};
    assert.deepEqual(Object.keys(await acceptedStudentA5Assets(doc,reader,false)),['cover']);
    await assert.rejects(acceptedStudentA5Assets(doc,{...reader,image:()=>Buffer.alloc(60,2)},false),{code:'student_a5_art_invalid'});
    const waiting={...reader,status:()=>[{slot:'cover',state:'pending'}]};
    assert.deepEqual(Object.keys(await acceptedStudentA5Assets(doc,waiting,true)),[]);
    await assert.rejects(acceptedStudentA5Assets(doc,waiting,false),{code:'student_a5_art_unreviewed'});
    for (const state of ['pending','review']){
      const noArt=skipArt=>({...reader,status:()=>[{slot:'cover',state,skipArt,digest}]});
      await assert.rejects(acceptedStudentA5Assets(doc,noArt('true'),false),{code:'student_a5_art_unreviewed'});
      assert.deepEqual(Object.keys(await acceptedStudentA5Assets(doc,noArt(true),false)),[]);
    }
  } finally { await app.close(); }
});

test('runtime requires all pilot inputs and reads the current virtual key after rotation',async()=>{
  const {studentA5PaidRuntime}=await import('../src/student-a5/delivery/paid-runtime.ts');
  const cfg={YX_STUDENT_A5_DRAFT_TENANT:'t_a',YX_STUDENT_A5_PILOT_INSTANCE_ID:'inst_a',
    YX_STUDENT_A5_BROWSER_PROOF_KEY:'a'.repeat(64),YX_STUDENT_A5_DISPATCH_SECRET:'b'.repeat(64),
    YX_STUDENT_A5_IMAGE_GATEWAY_URL:'http://gateway-front:4000/v1',
    YX_STUDENT_A5_VIRTUAL_KEY_FILE:'/run/student-a5-keys/virtual_key',YX_STUDENT_A5_ART_ROOT:'/data/student-a5-art'};
  assert.equal(studentA5PaidRuntime({}),null);
  assert.equal(studentA5PaidRuntime({...cfg,YX_STUDENT_A5_DISPATCH_SECRET:cfg.YX_STUDENT_A5_BROWSER_PROOF_KEY}),null);
  const headers=[];
  let key='sk-fixture-long-identifier';
  const runtime=studentA5PaidRuntime(cfg,()=>key,async(_url,init)=>{
    headers.push(init.headers.authorization);
    return new Response('{"mode":"student-a5-existing-credits-v1","model":"gpt-image-2.6-flare"}',
      {status:200,headers:{'content-type':'application/json'}});
  });
  assert.ok(runtime);
  assert.equal(await runtime.gateway.available(),true);
  key='sk-fixture-rotated-identifier';
  assert.equal(await runtime.gateway.available(),true);
  assert.deepEqual(headers,['Bearer sk-fixture-long-identifier','Bearer sk-fixture-rotated-identifier']);
  key=null;
  assert.equal(await runtime.gateway.available(),false);
});

test('only a bounded explicit pre-settlement refusal means no Workbench charge',async()=>{
  const config={base:'http://gateway-front:4000/v1',virtualKey:'sk-fixture-authorized-tenant',dispatchKey:'b'.repeat(64)};
  const attempt='c'.repeat(64);
  const response=(status,reason,metered)=>new Response('untrusted-provider-detail',{status,headers:{
    'x-yx-a5-rejected':reason,'x-yx-a5-metered':metered}});
  for(const reason of ['envelope','format','dimensions','staging']) {
    const gw=createStudentA5PaidGateway(config,async()=>response(502,reason,'0'));
    assert.deepEqual(await gw.submit(attempt,{aspect:'2:3',prompt:'封面'}),{state:'rejected',reason});
    assert.deepEqual(await gw.lookup(attempt),{state:'rejected',reason});
  }
  for(const args of [[502,'unknown','0'],[502,'format','1'],[502,'dimensions',''],[503,'format','0'],[202,'format','0']]) {
    const gw=createStudentA5PaidGateway(config,async()=>response(...args));
    assert.deepEqual(await gw.lookup(attempt),{state:'pending'});
  }
});
