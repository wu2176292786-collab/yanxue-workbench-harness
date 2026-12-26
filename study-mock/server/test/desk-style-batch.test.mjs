import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { freshDesk } from './desk-fixture.mjs';

async function setup(t) {
  const {get,post,app,A,url}=await freshDesk(t,{owner:true,project:{activityDate:'2027-05-15'}});
  let revision=0;
  async function send(command,payload,status=200) {
    const res=await post(revision,command,payload);
    assert.equal(res.statusCode,status,res.body);
    if(status===200) revision=res.json().revision;
    return res.json();
  }
  const briefVersion=(await get()).json().brief.version;
  await send('confirmVisual',{briefVersion,template:'orbit',previousVersion:0,reference:null,logo:null});
  async function add(materialId,template='ridge',extra={}){
    const itemId=(await send('createItem',{materialId})).state.items.at(-1).id;
    const design={title:materialId==='poster'?'观星':'湿地考察',activity:'体验营',date:materialId==='poster'?'2027-04-01':'2027-05-15',template,background:null,...extra};
    await send('saveDraft',{itemId,version:0,design});
    return {itemId,version:1};
  }
  return {get,send,add,app,A,url};
}
test('主视觉只套用到选中且有差异的件，保留文案及份数',async t=>{
  const {add,send}=await setup(t);
  const target=await add('banner'),same=await add('badge','orbit',{illustration:'通用'});
  await add('poster');
  const input={source:{version:1},fields:['palette','font'],targets:[target,same]};
  const {state}=await send('applyStyleBatch',input);
  const [banner,badge,poster]=state.items;
  const draft=banner.versions.at(-1).design;
  assert.equal(draft.template,'ridge');
  assert.equal(draft.title,'湿地考察');
  assert.equal(draft.activity,'体验营');
  assert.equal(draft.date,'2027-05-15');
  assert.equal(draft.background,null);
  assert.deepEqual(draft.palette,state.visuals[0].palette);
  assert.equal(draft.illustration,'通用');
  assert.equal(draft.styles.title.font,'sans');
  assert.equal(banner.quantity,1);
  assert.equal(badge.versions.length,2);
  assert.equal(poster.versions.length,2);
  assert.deepEqual(state.styleBatches[0].targets,input.targets);
  assert.deepEqual(state.styleBatches[0].changed,[target.itemId]);
});
test('来源海报仅同步勾选的标题，拒绝改日期、空选和已锁定项，撤销跳过后来锁定的件',async t=>{
  const {add,send,get}=await setup(t);
  const source=await add('poster','folio'),target=await add('banner'),other=await add('handbook');
  const input={source,fields:['title'],targets:[target,other]};
  await send('applyStyleBatch',{...input,fields:['date']},400);
  await send('applyStyleBatch',{...input,targets:[]},400);
  const {state}=await send('applyStyleBatch',input);
  assert.deepEqual(state.items[1].versions.at(-1).design,{...state.items[1].versions[1].design,title:'观星'});
  const locked={...target,version:2};
  await send('submitReview',locked);
  await send('confirmSchool',{...locked,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成校方回执'});
  await send('lockFinal',locked);
  await send('applyStyleBatch',{...input,targets:[other]},409);
  await send('applyStyleBatch',{...input,fields:['palette'],targets:[{...other,version:2},locked]},409);
  assert.equal((await get()).json().state.items[2].versions.length,3);
  const undo={batchId:state.styleBatches[0].id};
  const {state:after}=await send('undoStyleBatch',undo);
  assert.equal(after.items[1].status,'locked');
  assert.equal(after.items[1].versions.length,3);
  assert.equal(after.items[2].versions.length,4);
  assert.deepEqual(after.items[2].versions.at(-1).design,state.items[2].versions[1].design);
  await send('undoStyleBatch',undo,409);
});

for (const [name,palette,paper,ink,accent] of [
  ['古城海报',['#fff0cd','#f3b467','#9c392b'],[156,57,43],[255,240,205],[243,180,103]],
  ['自然笔记主视觉',['#174e3a','#397548','#f8f6df'],[248,246,223],[23,78,58],[57,117,72]],
]) test('仅套'+name+'配色保留听山的构图和字体，保存再导出的 PNG 使用校准色板',async t=>{
  const {get,send,add,app,A,url}=await setup(t);
  const target=await add('poster');
  const {brief}= (await get()).json();
  await send('confirmVisual',{briefVersion:brief.version,template:'folio',previousVersion:1,reference:null,logo:null});
  const source=name==='古城海报'?await add('poster','folio'):{version:2};
  const {state}=await send('applyStyleBatch',{source,fields:['palette'],targets:[target]});
  const design=state.items[0].versions[2].design;
  assert.equal(design.template,'ridge');
  assert.deepEqual(design.palette,palette);
  const next=await send('saveDraft',{...target,version:2,design:{...design,title:'探访古城'}});
  const res=await app.inject({url:url+'/sample',headers:A,method:'POST',
    payload:{...target,version:3,revision:next.revision,actorId:next.access.actorId}});
  assert.equal(res.statusCode,200);
  const {data,info}=await sharp(res.rawPayload).removeAlpha().raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([...data.subarray(0,3)],paper);
  const pixels=data.subarray(0,Math.floor(info.height*0.3)*info.width*3);
  assert.ok(pixels.includes(Buffer.from(ink)));
  assert.ok(pixels.includes(Buffer.from(accent)));
});

test('主视觉套用到手册时，副标题与正文也更新配色和字体，保留自定字号、位置、对齐与内容',async t=>{
  const {add,send}=await setup(t);
  const target=await add('handbook');
  const subtitle={x:53,y:26,size:35,align:'center',color:'#102030',font:'serif'};
  const body={x:18,y:31,size:26,align:'left',color:'#111222',font:'serif'};
  const design={title:'沿河笔记',template:'ridge',background:null,subtitle:'手绘地图',body:'第三组',styles:{subtitle,body}};
  await send('saveDraft',{...target,design});
  const {state}=await send('applyStyleBatch',{source:{version:1},fields:['font','palette'],targets:[{...target,version:2}]});
  const next=state.items[0].versions.at(-1).design;
  for(const key of ['subtitle','body']){
    assert.equal(next[key],design[key]);
    assert.deepEqual(next.styles[key],{...design.styles[key],color:'#fff2d0',font:'sans'});
  }
});
