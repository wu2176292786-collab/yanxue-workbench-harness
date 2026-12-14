process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { studentA5Source, checkStudentA5Draft } from '../src/planning/student-a5/source.ts';
import { draftFromSelection } from '../src/planning/student-a5/content.mjs';
const fields = entries => Object.fromEntries(Object.entries(entries).map(([key,value])=>[key,{value,status:'confirmed'}]));
function fixture() {
  const times = ['09:00','09:30','10:00','10:30','11:00'];
  const itinerary = [{ itemId:'meet', day:1,kind:'other',startAt:'08:45',title:'校门集合' },
    ...times.map((startAt,i)=>({itemId:'station'+i,day:1,kind:'course',startAt,title:'学习站'+i}))];
  const doc = { projectId:'p_test',tenantId:'t_a',revision:7,requirements:fields({
    theme:'一滴水的旅程',grade:'五年级',startDate:'2027-04-16',endDate:'2027-04-16',
    destination:'湿地公园',contact:'周老师',specialCare:'赵同学'
  }), confirmations:{curriculum:{stale:false},proposal:{stale:false}}, itinerary, resources:[{provider:'速捷汽车'}],budgetItems:[] };
  const review = {projectId:doc.projectId,tenantId:doc.tenantId,planningRevision:doc.revision,meetingPoint:'校门',checklist:['带铅笔'],safety:['跟紧队伍'],scheduleLabels:{},stationIds:times.map((_,i)=>'station'+i)};
  const selection = {stations:times.map((_,i)=>({id:'station'+i,title:'学习站'+i, goal:'寻找观察线索',
    question:'在第'+(i+1)+'处，你观察到了什么线索？', steps:['选一个对象','观察并作记录'], evidencePrompt:'画出你看到的一个细节',
    recordPrompts:['我找到了什么？']})),reflectionPrompts:['哪条记录最能支持你的判断？']};
  return {doc,review,selection};
}
test('source projects selected one-day facts, no contacts, no other-tenant review',()=>{
  const {doc,review}=fixture();
  const source=studentA5Source(doc,review);
  assert.equal(source.confirmed.date,true);
  assert.equal(source.confirmed.safety,true);
  assert.equal(source.schedule[0].activity,'校门集合');
  for (const v of ['速捷汽车','周老师','赵同学','t_a']) assert.ok(!JSON.stringify(source).includes(v));
  assert.throws(()=>studentA5Source(doc,{...review,tenantId:'other'}),{status:404});
});
test('unreviewed safety and reopened curriculum do not clear the print gate',()=>{
  const {doc,review,selection}=fixture();
  const skipped=studentA5Source(doc,null);
  assert.equal(skipped.confirmed.safety,false);
  assert.ok(skipped.pending.length);
  doc.confirmations.curriculum.stale=true;
  const source=studentA5Source(doc,review);
  const draft=draftFromSelection({source,expectedSourceRevision:7,expectedRevision:0,selection});
  assert.equal(checkStudentA5Draft(doc,review,draft).ready,false);
});
test('parallel courses are grouped without dropping one; reviewed labels are bound to starts',()=>{
  const {doc,review}=fixture();
  doc.itinerary.push({itemId:'parallel',day:1,kind:'course',startAt:'09:00',title:'并行课程'});
  assert.equal(studentA5Source(doc,review).schedule.filter(row=>row.time==='09:00').length,1);
  assert.match(studentA5Source(doc,review).schedule[1].activity,/学习站0／并行课程/);
  const labels={'09:00':'分组并行观察','07:00':'不在行程中'};
  assert.equal(studentA5Source(doc,{...review,scheduleLabels:labels}).schedule[1].activity,'分组并行观察');
  assert.ok(!studentA5Source(doc,{...review,scheduleLabels:labels}).schedule.some(row=>row.time==='07:00'));
});
test('old review, multi-day schedule and unknown stations fail closed',()=>{
  const {doc,review}=fixture();
  assert.throws(()=>studentA5Source({...doc,revision:8},review),{code:'student_a5_source_changed'});
  assert.throws(()=>studentA5Source(doc,{...review,stationIds:['fake']}),{code:'student_a5_course_ref'});
  assert.throws(()=>studentA5Source({...doc,itinerary:[{...doc.itinerary[0],day:2}]},review),{code:'student_a5_single_day'});
});
test('illustration instructions do not bypass the existing privacy check',()=>{
  const {doc,review,selection}=fixture();
  const source=studentA5Source(doc,review);
  const draft=draftFromSelection({source,expectedSourceRevision:7,expectedRevision:0,selection});
  assert.equal(checkStudentA5Draft(doc,review,draft).ready,true);
  draft.stations[0].illustrationBrief='校门口画上速捷汽车';
  assert.throws(()=>checkStudentA5Draft(doc,review,draft),{code:'student_a5_private'});
});

test('final-step art request cannot skip the content gate or send the booklet page',async()=>{
  const {planStudentA5Illustrations}=await import('../src/planning/student-a5/illustration-plan.ts');
  const {doc,review,selection}=fixture();
  selection.stations[1].illustrationBrief='石头和落叶放在观察盒，左侧留空';
  const source=studentA5Source(doc,review);
  const draft=draftFromSelection({source,expectedSourceRevision:7,expectedRevision:0,selection});
  const input={doc,review,draft,expectedSourceRevision:7,expectedDraftRevision:0,slots:['cover','station1']};
  const artwork=planStudentA5Illustrations(input);
  assert.deepEqual(artwork.map(x=>[x.slot,x.page,x.aspect]),[['cover',1,'2:3'],['station1',8,'3:2']]);
  for(const value of ['2027-04-16','校门','跟紧队伍','第2处','湿地公园']) assert.ok(!artwork[1].prompt.includes(value));
  assert.throws(()=>planStudentA5Illustrations({...input,slots:['cover','cover']}),{code:'student_a5_slots'});
  assert.throws(()=>planStudentA5Illustrations({...input,slots:['station0']}),{code:'student_a5_brief_required'});
  assert.throws(()=>planStudentA5Illustrations({...input,expectedDraftRevision:1}),{code:'student_a5_revision'});
  const edited=structuredClone(draft);
  edited.stations[1].question='第2处的记录如何比较？';
  const next=planStudentA5Illustrations({...input,draft:edited});
  assert.equal(next[0].visualBasis,artwork[0].visualBasis);
  assert.notEqual(next[1].visualBasis,artwork[1].visualBasis);
  const reopened={...doc,confirmations:{...doc.confirmations,curriculum:{stale:true}}};
  assert.throws(()=>planStudentA5Illustrations({...input,doc:reopened}),{code:'student_a5_not_ready'});
});

test('existing planning CAS persists a separate A5 edition, without replacing legacy artifacts',async()=>{
  const {writeStudentA5Selection}=await import('../src/planning/student-a5/draft-store.ts');
  const {doc,review,selection}=fixture();
  doc.artifacts=[{type:'student_handbook',version:2}];
  doc.handbooks={teacher:{version:3}};
  let stored=doc;
  const store={save:async(next, expected)=>{
    if(stored.revision!==expected)return false;
    stored=structuredClone(next);return true;
  }};
  const input={store,doc,actor:'user',review,expectedPlanningRevision:7,expectedDraftRevision:0,selection,now:120};
  await assert.rejects(writeStudentA5Selection({...input,actor:'agent'}),{code:'student_a5_operator_only'});
  const results=await Promise.allSettled([writeStudentA5Selection(input),writeStudentA5Selection(input)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'student_a5_revision');
  assert.equal(stored.revision,8);
  assert.equal(stored.studentA5.draft.draftRevision,1);
  assert.deepEqual(stored.artifacts,doc.artifacts);
  assert.deepEqual(stored.handbooks,doc.handbooks);
  assert.equal(checkStudentA5Draft(stored,stored.studentA5.review,stored.studentA5.draft).ready,true);
  const again=await writeStudentA5Selection({...input,doc:stored,review:stored.studentA5.review,expectedPlanningRevision:8,expectedDraftRevision:1});
  assert.equal(again.planningRevision,8);
  assert.equal(again.state.draft.draftRevision,1);
});

test('native draft route is tenant scoped, rejects agent writes and marks upstream edits stale',async()=>{
  const [{default:fastify},{registerStudentA5AuthoringRoutes}]=await Promise.all([
    import('fastify'),import('../src/planning/student-a5/authoring-routes.ts')
  ]);
  const {doc,review,selection}=fixture();
  let stored=doc;
  const app=fastify();
  app.setErrorHandler((e,_req,reply)=>reply.code(e.status ?? e.statusCode ?? 500).send({code:e.code}));
  registerStudentA5AuthoringRoutes(app,{
    pilotTenant:'t_a',
    load:async req=>({project:{tenantId:req.headers['x-test-tenant']??'t_a'},doc:stored}),
    assertWrite:async req=>{if(req.headers['x-test-deny']) throw Object.assign(new Error('denied'),{status:403})},
    store:()=>({save:async (next,expected)=>{
      if(stored.revision!==expected)return false;
      stored=structuredClone(next);return true;
    }}),
    now:()=>200,
  });
  try {
    const url='/api/projects/p_test/planning/student-a5/draft';
    const body={expectedPlanningRevision:7,expectedDraftRevision:0,
      review:{meetingPoint:review.meetingPoint,checklist:review.checklist,safety:review.safety,
        scheduleLabels:review.scheduleLabels,stationIds:review.stationIds},selection};
    for (const headers of [{'x-test-tenant':'t_b'},{'x-yx-actor':'agent'}]) {
      const r=await app.inject({url,method:'PUT',headers,payload:body});
      assert.equal(r.statusCode,404);
    }
    assert.equal((await app.inject({url,headers:{'x-test-deny':'1'}})).statusCode,403);
    const before=await app.inject({url});
    assert.equal(before.statusCode,200);
    assert.equal(before.json().draft,null);
    assert.equal((await app.inject({url,method:'PUT',payload:{...body,review:{...body.review,tenantId:'t_b'}}})).statusCode,422);
    assert.equal((await app.inject({url,method:'PUT',payload:{...body,review:{...body.review,scheduleLabels:{'07:00':'错误时间'}}}})).statusCode,422);
    const good=await app.inject({url,method:'PUT',payload:body});
    assert.equal(good.statusCode,200,good.body);
    assert.equal(good.json().assessment.ready,true);
    assert.equal((await app.inject({url,method:'PUT',payload:body})).statusCode,409);
    stored={...stored,revision:stored.revision+1};
    const after=await app.inject({url});
    assert.equal(after.statusCode,200,after.body);
    assert.equal(after.json().stale,true);
    assert.equal(after.json().draft,null);
    assert.equal(after.json().draftRevision,1);
  } finally { await app.close(); }
});

test('five-station pilot: scoped Agent summary is not legacy content; teacher edits retain the A5 draft without relaxing CAS', async t => {
  const {default: fastify} = await import('fastify');
  const {registerPlanningRoutes} = await import('../src/planning/routes.ts');
  const {seedDoc} = await import('../src/planning/model.ts');
  const {doc,review,selection} = fixture();
  const project = {projectId:doc.projectId,tenantId:doc.tenantId,name:'五站湿地仿真'};
  const book = '/api/projects/p_test/planning';
  let stored = {...seedDoc(project, 1),...doc,revision:3,resources:[],
    itinerary:doc.itinerary.map((v,i)=>({...v,endAt:doc.itinerary[i+1]?.startAt??'11:30'}))};
  const oldTenant=process.env.YX_STUDENT_A5_DRAFT_TENANT;
  process.env.YX_STUDENT_A5_DRAFT_TENANT='t_a';
  const app=fastify();
  t.after(async()=>{await app.close();});
  app.setErrorHandler((e,_req,reply)=>reply.code(e.status??e.statusCode??500).send({code:e.code,message:e.message}));
  try {
    registerPlanningRoutes(app,{
      loadProject:async()=>({project}),assertProjectWrite:async()=>{},now:()=>100,
      planningStore:{get:async()=>structuredClone(stored),save:async(next,expected)=>{
        if(stored.revision!==expected)return false;
        stored=structuredClone(next);return true;
      }},
    });
  } finally {
    if(oldTenant===undefined)delete process.env.YX_STUDENT_A5_DRAFT_TENANT;
    else process.env.YX_STUDENT_A5_DRAFT_TENANT=oldTenant;
  }
  const agent={'x-yx-actor':'agent'};
  const get=(suffix='',headers=agent)=>app.inject({url:book+suffix,headers});
  const draftURL=book+'/student-a5/draft';
  const put={expectedPlanningRevision:3,expectedDraftRevision:0,
    review:{meetingPoint:review.meetingPoint,checklist:review.checklist,safety:review.safety,
      stationIds:review.stationIds,scheduleLabels:{}}, selection};
  const saved=await app.inject({method:'PUT',url:draftURL,payload:put});
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(saved.json().assessment.ready,true);
  const expected={draftRevision:1,stationCount:5,stale:false,contentReady:true};
  const read=await get();
  assert.equal(read.statusCode,200,read.body);
  const snap=read.json();
  assert.equal(snap.revision,4);
  assert.equal(snap.stages.find(s=>s.key==='handbook').status,'in_progress');
  assert.equal(snap.stages.find(s=>s.key==='handbook').draftOnly,true);
  assert.deepEqual(snap.studentA5Summary,expected);
  const legacy=(await get('/handbooks/student')).json();
  assert.equal(legacy.version,0);
  assert.deepEqual(legacy.chapters,{});
  assert.deepEqual(legacy.studentA5Summary,expected);
  assert.equal((await get('/handbooks/teacher')).json().studentA5Summary,undefined);
  assert.equal((await get('/student-a5/draft')).statusCode,404);
  assert.equal((await app.inject({url:draftURL,headers:agent,method:'PUT',payload:put})).statusCode,404);
  for(const info of [legacy,snap]){
    assert.equal(info.studentA5,undefined);
    for(const hidden of ['带铅笔','哪条记录最能支持你的判断','跟紧队伍','recordPrompts','pdfUrl','illustrationBrief'])
      assert.ok(!JSON.stringify(info).includes(hidden),hidden);
  }
  assert.equal((await app.inject({url:book+'/stages/handbook/confirm',method:'POST',payload:{expectedRevision:4}})).statusCode,409);
  const teacher=await app.inject({url:book+'/handbooks/teacher',method:'PATCH',headers:agent,
    payload:{expectedRevision:4,chapters:{staffing:'教师分组核对各站安排'}}});
  assert.equal(teacher.statusCode,200,teacher.body);
  assert.equal(teacher.json().revision,5);
  const current=(await get('/student-a5/draft',{})).json();
  assert.equal(current.stale,false);
  assert.deepEqual(current.draft,{...saved.json().draft,sourceRevision:5});
  assert.deepEqual((await get()).json().studentA5Summary,expected);
  assert.equal((await app.inject({url:draftURL,method:'PUT',payload:{...put,expectedPlanningRevision:4,expectedDraftRevision:1}})).statusCode,409);
  assert.equal((await app.inject({url:draftURL,method:'PUT',payload:{...put,expectedPlanningRevision:5,expectedDraftRevision:0}})).statusCode,409);
  const reopened=await app.inject({url:book+'/stages/curriculum/reopen',method:'POST',payload:{expectedRevision:5}});
  assert.equal(reopened.statusCode,200,reopened.body);
  assert.deepEqual(reopened.json().studentA5Summary,{...expected,stale:true,contentReady:false});
  assert.equal((await get('/student-a5/draft',{})).json().draft,null);
  assert.equal((await get('/handbooks/student')).json().studentA5Summary.stale,true);
});

test('unrelated updates never revive prior stale drafts, mask source changes or permit private data',async()=>{
  const {carryStudentA5Review,studentA5Summary}=await import('../src/planning/student-a5/state.ts');
  const {doc,review,selection}=fixture();
  const source=studentA5Source(doc,review);
  const draft=draftFromSelection({source,expectedSourceRevision:7,expectedRevision:1,selection});
  doc.studentA5={review,draft};
  assert.equal(studentA5Summary(doc,doc,'t_b'),undefined);
  assert.equal(studentA5Summary(doc,{...doc,projectId:'p_other'},'t_a'),undefined);
  assert.equal(studentA5Summary(doc,{...doc,tenantId:'t_other'},'t_a'),undefined);
  assert.equal(studentA5Summary(doc,doc,undefined),undefined);
  for(const change of [
    d=>d.requirements.destination.value='其他地方',
    d=>d.requirements.grade.status='pending',
    d=>d.itinerary[1].objective='学习目标有变',
    d=>d.confirmations.proposal.stale=true,
    d=>d.proposal={m10:{content:'安全规则已改'}},
    d=>d.resources.push({provider:'学习站'}),
    d=>d.tenantId='t_b',
    d=>d.revision++,
  ]) {
    const copy=structuredClone(doc);copy.revision++;change(copy);
    carryStudentA5Review(doc,copy);
    assert.equal(copy.studentA5.review.planningRevision,7);
    const later=structuredClone(copy);later.revision++;
    carryStudentA5Review(copy,later);
    assert.equal(later.studentA5.review.planningRevision,7);
  }
  const independent=structuredClone(doc);independent.revision++;independent.review={note:'校内备忘'};
  carryStudentA5Review(doc,independent);
  assert.equal(independent.studentA5.review.planningRevision,8);
  assert.equal(independent.studentA5.draft.draftRevision,1);
  assert.equal(doc.studentA5.review.planningRevision,7);
});
