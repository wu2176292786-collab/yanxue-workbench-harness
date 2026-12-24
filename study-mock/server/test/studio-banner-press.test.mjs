import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import Fastify from 'fastify';
import { bannerModel, bannerPaper, bannerSize, bannerType, letteredPng } from '../src/studio/banner-press.ts';
import { registerStudioRoutes } from '../src/studio/routes.ts';
import { printContext, renderPrint } from '../src/studio/print-proof.ts';
import { closeOcr } from '../src/studio/compositor/ocr.ts';
import { pressPlan } from '../src/studio/press.ts';

const size={w:1200,h:100,unit:'cm'};
const values={title:'津门城事：海河漕运与老城街巷的现场地理课',organization:'天津市南开区实验中学',date:'2027-04-16 至 2027-04-18'};
function fixture() {
  return {id:'r',materialId:'banner',quantity:1,status:'pending',assetId:null,specs:{studio:{
    v:1,rev:1,confirmed:true,addedBy:'user',size:{custom:size},values:{...values},sources:{},style:'',extra:'海河漕船和老街'
  }}};
}

test('独立文字层仅接受可印条幅，拒绝缺字和溢出，不截断副标题',()=>{
  const {trimW:w,trimH:h}=bannerSize('banner',size,values);
  for(const entry of ['date','organization','title'])
    assert.throws(()=>bannerSize('banner',size,{...values,[entry]:''}),{code:'invalid_banner'});
  for (const invalid of [{w:1200,h:99},{w:1100,h:100},{w:240,h:70},{unit:'px'}])
    assert.throws(()=>bannerSize('banner',{...size,...invalid},values),{code:'invalid_banner'});
  assert.throws(()=>bannerSize('poster',size,values));
  const outlines=bannerType(values,w,h);
  assert.match(outlines,/<path /);
  assert.doesNotMatch(outlines,/<text|<image|transform=|href=/);
  for (const key of ['title','date','organization','subtitle'])
    assert.notEqual(bannerType({...values,[key]:'春天 & 秋天'},w,h),outlines);
  assert.throws(()=>bannerType({...values,title:'🚀'},w,h));
  assert.throws(()=>bannerType({...values,title:'极'.repeat(90)},w,h));
});

test('重新排字绑定新清单，旧制版继续拒绝过期请求，文字不会送入超分',async t=>{
  t.after(closeOcr);
  const row=fixture();
  row.specs.studio.request={contentKey:'old',visualSpecRevision:null};
  assert.throws(()=>printContext('p',row,null),{code:'stale_proof'});
  const input=await sharp({create:{width:1440,height:480,channels:3,background:'#f0e9df'}}).png().toBuffer();
  const proof=await renderPrint('p',row,null,'banner',input,null);
  const {plan,outlines}=pressPlan(row,null,proof.recipe,3,{top:0,compensate:false});
  assert.equal(plan.bannerLayout,true);
  assert.equal(plan.pageScale,10);
  assert.equal(outlines,proof.recipe.svg);
  assert.deepEqual([plan.width,plan.height],[35451,2971]);
  const hd = pressPlan(row,null,proof.recipe,3,{top:0,compensate:false,dpi:150});
  assert.deepEqual([hd.plan.width,hd.plan.height,hd.plan.dpi],[70902,5941,150]);
  assert.deepEqual([hd.plan.trimW,hd.plan.trimH,hd.outlines],[plan.trimW,plan.trimH,outlines]);
  for(const opt of [{dpi:300},{compensate:true},{top:1}])
    assert.throws(()=>pressPlan(row,null,proof.recipe,3,{top:0,compensate:false,dpi:150,...opt}),{code:'dual_invalid'});
  assert.ok(proof.paper.equals(await bannerPaper(input,12)));
  assert.throws(()=>pressPlan(row,null,proof.recipe,3));
  const png=await letteredPng(proof.paper,outlines,7680,640);
  const meta=await sharp(png).metadata();
  assert.deepEqual([meta.width,meta.height],[7680,640]);
  assert.ok((await sharp(png).extract({left:3000,top:110,width:1200,height:220}).png().toBuffer()).length>8000);
  row.specs.studio.values.date='2028年3月';
  assert.throws(()=>pressPlan(row,null,proof.recipe,3,{top:0,compensate:false}),{code:'stale_proof'});
});

test('用户单张请求绑定 2.6 和 3∶1，无字提示不附校名日期，服务离线时不记生图',async t=>{
  const root=mkdtempSync(join(tmpdir(),'banner-'));
  Object.assign(process.env,{YX_PRESS_DIR:root,YX_PRESS_DUAL:'on',YX_STUDIO_ARTWORK:'on',NODE_ENV:'test',YX_LOCAL_TRUST_BROWSER:'1'});
  const row=fixture();
  const app=Fastify();
  app.setErrorHandler((e,req,reply)=>reply.code(e.status||500).send({message:e.message}));
  const projectStore={listMaterials:async()=>[row],patchMaterial:async(pid,r,patch)=>Object.assign(row,patch)};
  registerStudioRoutes(app,{loadProject:async()=>({project:{projectId:'p'},projectStore}),assertProjectWrite:async()=>{}});
  const db=new DatabaseSync(join(root,'press.db'));
  t.after(async()=>{db.close();await app.close();rmSync(root,{recursive:true})});
  const call=(payload={},headers={})=>app.inject({url:'/api/projects/p/studio/sheet/items/r/prompt',method:'POST',headers,
    payload:{model:bannerModel,ratios:['3:1'],expectedRevision:1,bannerLayout:true,...payload}});
  assert.equal((await call()).statusCode,503);
  const now=Date.now();
  for(const table of ['worker','dual_worker']) db.prepare('INSERT INTO '+table+' VALUES(1,?)').run(now);
  assert.equal((await call({model:'other'})).statusCode,422);
  assert.equal((await call({ratios:['7:1']})).statusCode,422);
  assert.notEqual((await call({}, {'x-yx-actor':'agent'})).statusCode,200);
  assert.equal(row.specs.studio.rev,1);
  const res=await call();
  assert.equal(res.statusCode,200,res.body);
  const body=res.json();
  assert.ok(body.bannerLayout);
  assert.equal(body.aspectRatio,'3:1');
  assert.match(body.prompt,/海河漕船和老街/);
  assert.doesNotMatch(body.prompt,/实验中学|2027/);
  assert.equal(body.item.revision,2);
  assert.equal((await call()).statusCode,409);
  const fallback=await call({ratios:['1:1','3:2','2:3'],expectedRevision:2});
  assert.equal(fallback.json().aspectRatio,'3:2');
  assert.match(fallback.json().prompt,/3:2/);
  const scene=await sharp({create:{width:1536,height:1024,channels:3,background:'#fedcba'}}).png().toBuffer();
  const art=await sharp(await bannerPaper(scene,12)).metadata();
  assert.deepEqual([art.width,art.height],[6144,512]);
});
