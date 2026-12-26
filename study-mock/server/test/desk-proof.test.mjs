import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDesk } from './desk-fixture.mjs';

async function ok(req) {
  const res = await req;
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}

const project = {activityDate:'2027-04-05'};
const design = {title:'探索', background:null, date:'2027年4月5日'};
const style = {x:8, y:99, size:120, color:'#0b4561', font:'sans', align:'left'};

test('空标题、日期不符及越界可存稿，校稿定位到层。改正后复查清除', async t => {
  const {post,get} = await freshDesk(t,{project});
  const itemId = (await ok(post(0,'createItem',{}))).state.items[0].id;
  const first = await ok(post(1,'saveDraft',{itemId, version:0,
    design:{...design,title:'　',date:'2027-04-07',styles:{date:style}}}));
  const errors = first.proofs[itemId].issues.filter(i=>i.level==='error');
  assert.deepEqual(errors.map(i=>[i.code,i.layer]),[['title','title'],['date','date'],['bounds','date']]);
  assert.equal(first.proofs[itemId].blocked,true);
  await ok(post(2,'saveDraft',{itemId,version:1,design}));
  const checked = (await ok(get())).proofs[itemId];
  assert.equal(checked.blocked,false);
  assert.deepEqual(checked.issues.map(i=>[i.code,i.level]),[['fact-theme','unknown'],['spelling','unknown'],['font','unknown']]);
});

test('活动资料缺日期不可定稿，但能提交审稿', async t => {
  const {post} = await freshDesk(t);
  const itemId = (await ok(post(0,'createItem',{}))).state.items[0].id;
  await ok(post(1,'saveDraft',{itemId,version:0,design}));
  const doc = await ok(post(2,'submitReview',{itemId,version:1}));
  assert.equal(doc.proofs[itemId].blocked,true);
  assert.ok(doc.proofs[itemId].issues.some(i=>i.code==='fact-activityDate'));
});

test('疑似低对比建议可注明理由，按件、版本与用户记录，不沿用到下一版',async t=>{
  const {post} = await freshDesk(t,{project});
  const itemId = (await ok(post(0,'createItem',{}))).state.items[0].id;
  const pale = {...design,styles:{title:{...style,y:15,color:'#ffffff'}}};
  const first = await ok(post(1,'saveDraft',{itemId,version:0,design:pale}));
  assert.ok(first.proofs[itemId].issues.some(i=>i.code==='contrast' && i.level==='advice'));
  assert.equal(first.proofs[itemId].blocked,true);
  const target={itemId,version:1};
  assert.equal((await post(2,'acceptProof',{...target,reason:'  '})).statusCode,400);
  const next=await ok(post(2,'acceptProof',{...target,reason:'已核对打样',authorId:'伪造'}));
  assert.equal(next.proofs[itemId].blocked,false);
  assert.equal(next.proofs[itemId].decision.authorId,next.access.actorId);
  const updated=await ok(post(3,'saveDraft',{...target,design:pale}));
  assert.equal(updated.proofs[itemId].blocked,true);
});

test('制版参数试算按净尺寸和含出血像素检查，低像素或漏出血给出修正值',async t=>{
  const {post} = await freshDesk(t,{project});
  const itemId = (await ok(post(0,'createItem',{materialId:'banner',sizeIndex:7}))).state.items[0].id;
  await ok(post(1,'saveDraft',{itemId,version:0,design}));
  const check=async print=>(await ok(post(2,'checkPrint',{itemId,version:1,print}))).issues.map(i=>i.code);
  assert.deepEqual(await check({widthMm:7900,heightMm:700,widthPx:500,heightPx:40}),['spec','bleed','pixels']);
  assert.deepEqual(await check({widthMm:8000,heightMm:700,widthPx:23640,heightPx:2085,bleedMm:3}),[]);
});

test('底图按物料实际尺寸计算像素密度，图中文字只列待人工核实',async t=>{
  const {get,post,assetStore,projectId,workspaceId}=await freshDesk(t,{owner:true,project});
  const ownerId=(await ok(get())).access.actorId;
  const version='2027-01-01T00:00:00Z';
  const background={id:'a_aaa123',version,ownerId};
  await assetStore.create({id:background.id,kind:'upload',filename:'背景.png',contentType:'image/png',
    size:10,width:600,height:900,folderId:null,tags:[],ownerUserId:ownerId,projectId,workspaceId,
    trashedAt:null,createdAt:version,updatedAt:version});
  const itemId=(await ok(post(0,'createItem',{sizeIndex:0}))).state.items[0].id;
  const first=await ok(post(1,'saveDraft',{itemId,version:0,design:{...design,background}}));
  const {issues}=first.proofs[itemId];
  assert.ok(issues.some(i=>i.code==='image-text' && i.level==='unknown'));
  assert.match(issues.find(i=>i.code==='resolution').message,/25 PPI/);
});

test('活动名中的校名按负责人确认的活动资料核对，保留创意标题，标明本版日期来源',async t=>{
  const {get,post}=await freshDesk(t,{owner:true,project});
  const {brief}=await ok(get());
  await ok(post(0,'saveBrief',{version:brief.version,edits:{school:'海河小学'},confirm:true}));
  const itemId=(await ok(post(1,'createItem',{}))).state.items[0].id;
  const {proofs}=await ok(post(2,'saveDraft',{itemId,version:0,
    design:{...design,activity:'阳光小学 · 湿地探索营',date:'2027-04-06'}}));
  const errors=proofs[itemId].issues.filter(i=>i.level==='error');
  assert.deepEqual(errors.map(i=>i.layer).sort(),['activity','date']);
  for(const issue of errors) assert.match(issue.message,/活动资料 · 负责人确认/);
  assert.match(errors.find(i=>i.layer==='activity').message,/海河小学/);
});

test('按标明的字段逐层比对主题、日期和学生人数，创意文案与师生总数不作学生人数断言',async t=>{
  const {post}=await freshDesk(t,{project:{...project,theme:'湿地观鸟'}});
  const itemId=(await ok(post(0,'createItem',{}))).state.items[0].id;
  const saved=await ok(post(1,'saveDraft',{itemId,version:0,design:{...design,
    title:'师生 135 人一起探索',subtitle:'主题：海洋科考',body:'学生人数：110人，活动日期：2027-04-06'}}));
  const errors=saved.proofs[itemId].issues.filter(i=>i.level==='error');
  assert.deepEqual(errors.map(i=>i.layer).sort(),['body','body','subtitle']);
  for(const value of ['湿地观鸟','120','2027-04-05']) {
    assert.ok(errors.some(i=>i.message.includes(value) && i.message.includes('项目资料')),value);
  }
});

test('学生胸牌份数与已核人数不同只作业务建议，不拦截确认，也不套用到教师胸牌',async t=>{
  const {post}=await freshDesk(t,{owner:true,project});
  const itemId=(await ok(post(0,'createItem',{materialId:'badge',purpose:'学生',quantity:125}))).state.items[0].id;
  const saved=await ok(post(1,'saveDraft',{itemId,version:0,design:{...design,title:'学生'}}));
  const result=saved.proofs[itemId];
  const issue=result.issues.find(i=>i.code==='badge-quantity');
  assert.equal(issue?.level,'advice');
  assert.match(issue.message,/125 份/);
  assert.match(issue.message,/项目资料.*120/);
  assert.match(issue.message,/Q7/);
  assert.equal(result.blocked,false);
  await ok(post(2,'submitReview',{itemId,version:1}));
  await ok(post(3,'confirmSchool',{itemId,version:1,confirmer:'老师',confirmedAt:Date.now(),evidence:'合成凭证'}));
  const teacher=(await ok(post(4,'createItem',{materialId:'badge',purpose:'教师',quantity:5}))).state.items[1];
  const doc=await ok(post(5,'saveDraft',{itemId:teacher.id,version:0,design:{...design,title:'教师'}}));
  assert.equal(doc.proofs[teacher.id].issues.some(i=>i.code==='badge-quantity'),false);
  assert.equal(doc.state.items[0].badgeRole,'学生');
  assert.equal(teacher.badgeRole,'教师');
  const copy=await ok(post(6,'restoreCopy',{itemId:teacher.id,version:1}));
  const restored=copy.state.items[2];
  assert.equal(restored.badgeRole,'教师');
  assert.equal(copy.proofs[restored.id].issues.some(i=>i.code==='badge-quantity'),false);
});

test('副标题、正文等层的个人信息和内部资料逐层标记，禁出内容不回显在校稿清单，不能带警示绕过',async t=>{
  const {post,app,url,A}=await freshDesk(t,{owner:true,project});
  const itemId=(await ok(post(0,'createItem',{}))).state.items[0].id;
  const doc=await ok(post(1,'saveDraft',{itemId,version:0,design:{
    ...design,title:'学生名单：合成甲',subtitle:'内部成本 519 元',body:'电话 １３８-００００-００００',
    activity:'内部备注：合成资料',date:'证件号：110000201001010000',
  }}));
  const result=doc.proofs[itemId];
  assert.deepEqual(result.issues.filter(i=>i.level==='error').map(i=>i.layer).sort(),
    ['activity','body','date','subtitle','title']);
  assert.equal(result.blocked,true);
  assert.equal(result.externalBlocked,true);
  assert.doesNotMatch(JSON.stringify(result),/合成甲|５１９|519|１３８|合成资料|110000/);
  for(const [path,payload] of [['sample',{itemId,version:1}],
      ['bundle',{mode:'review',lines:[{itemId,version:1,status:'editing'}]}]]) {
    const res=await app.inject({method:'POST',headers:A,url:url+'/'+path,payload:{...payload,actorId:doc.access.actorId,revision:doc.revision}});
    assert.equal(res.statusCode,409);
    assert.equal(res.json().error,'external_content');
  }
});

test('缺依据和未识别的字词交人工，缺必要活动资料仍不能定稿，暂存主题不作已确认事实',async t=>{
  const {post,get}=await freshDesk(t,{owner:true,project:{school:null,headcount:null}});
  const {brief}=await ok(get());
  await ok(post(0,'saveBrief',{version:brief.version,edits:{theme:'海洋环境'},confirm:false}));
  const itemId=(await ok(post(1,'createItem',{materialId:'badge',purpose:'学生'}))).state.items[0].id;
  const result=(await ok(post(2,'saveDraft',{itemId,version:0,design:{...design,subtitle:'主题：观鸟'}}))).proofs[itemId];
  assert.equal(result.blocked,true);
  assert.equal(result.issues.some(i=>i.level==='error'),false);
  const unknown=result.issues.filter(i=>i.level==='unknown').map(i=>i.message).join(' ');
  for(const label of ['学校','活动日期','主题','活动资料 · 人工修改','学生人数','错别字']) assert.ok(unknown.includes(label),label);
});

test('疑似重复词只作可说明的校对建议，发现明确校名冲突时说明不能代替更正',async t=>{
  const {post}=await freshDesk(t,{owner:true,project});
  const itemId=(await ok(post(0,'createItem',{}))).state.items[0].id;
  const first=await ok(post(1,'saveDraft',{itemId,version:0,
    design:{...design,subtitle:'湿地研学研学之旅',activity:'第二小学 · 湿地探索营'}}));
  const typo=first.proofs[itemId].issues.find(i=>i.level==='advice' && i.layer==='subtitle');
  assert.match(typo?.message ?? '',/重复/);
  const result=await ok(post(2,'acceptProof',{itemId,version:1,reason:'保留原活动口号'}));
  assert.equal(result.proofs[itemId].blocked,true);
  await ok(post(3,'submitReview',{itemId,version:1}));
  const response=await post(4,'confirmSchool',{itemId,version:1,confirmer:'老师',confirmedAt:Date.now(),evidence:'合成凭证'});
  assert.equal(response.json().error,'proof_blocked');
});

test('宣传语不当作校名，主题内间隔号保留，不能把正确的主题拆成冲突',async t=>{
  const {post}=await freshDesk(t,{project:{...project,theme:'海河·自然'}});
  const itemId=(await ok(post(0,'createItem',{}))).state.items[0].id;
  const result=(await ok(post(1,'saveDraft',{itemId,version:0,
    design:{...design,activity:'欢迎阳光小学',subtitle:'主题：海河·自然'}}))).proofs[itemId];
  assert.equal(result.blocked,false);
  assert.ok(result.issues.some(i=>i.level==='unknown' && i.layer==='activity' && i.message.includes('阳光小学')));
});
