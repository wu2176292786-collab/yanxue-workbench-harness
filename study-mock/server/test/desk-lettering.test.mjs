import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {setup} from './desk-paid-fixture.mjs';
import {layout} from '../src/studio/desk/layout.ts';
import {consistentWords,validWords,onNewPicture,wordsFrom} from '../src/studio/desk/pictureText.ts';
import * as client from '../../../plugins/study-material-design/src/client/desk/pictureText.ts';
import {layout as clientLayout} from '../../../plugins/study-material-design/src/client/desk/layout.ts';

const design={title:'沿着海河读天津',subtitle:'城市人文研学',body:'在桥梁与街巷中，读懂一座城',activity:'海河实验学校',date:'2027-04-16',background:null};
const all=wordsFrom(design,'all');
const request=(x,pictureText)=>({item:x.item,version:1,mode:'base',topic:'天津海河晨光',pictureText});

test('确认绑定原文，不能静默改字、漏传文字或重复扣费，画面和文案同步留存',async t=>{
  const x=await setup(t);
  const doc=await x.work('paidQuote',request(x,all));
  assert.equal(doc.paid.lettering,true);
  const q=doc.paid.history[0];
  assert.equal(q.model,'gpt-image-2.6-flare');
  assert.deepEqual(q.pictureText,all);
  for(const value of Object.values(all.words))assert.equal(q.prompt.split(value).length,2);
  await x.work('paidConfirm',x.approve(q),409);
  await x.work('paidConfirm',{...x.approve(q),pictureText:{kind:'all',words:{...all.words,title:'不同的标题'}}},409);
  assert.equal(x.records.length,0);
  const consent={...x.approve(q),pictureText:q.pictureText};
  await x.work('paidConfirm',consent);
  await x.work('paidConfirm',consent);
  await x.step();await wait(3200);
  assert.equal(x.records.length,1);
  assert.equal((await x.top()).status,'ready');
  assert.deepEqual((await x.top()).pictureText,all);
  assert.equal((await x.read()).paid.remaining,11);
});

test('拒绝名单、跨字段拼接联系方式、内部价格、伪造图层和超量的入画文本',async t=>{
  const x=await setup(t);
  for(const words of [
    {title:'电话名单'},{title:'学生',subtitle:'姓名：小春'},
    {title:'13',body:'9123',activity:'45678'},{title:'海河',date:'139-1234-5678'},
    {title:'海河',body:'内部成本 23'},{title:'海河',extra:'未展示'},
    {title:'海河',date:'日期\n第二行'},{title:'海河',body:'长'.repeat(149)},
    {title:' '},{title:[]},{subtitle:'不含标题'}
  ])await x.work('paidQuote',request(x,{kind:'all',words}),400);
  await x.work('paidQuote',request(x,{kind:'heading',words:{title:'标题',body:'暗含正文'}}),400);
  await x.work('paidQuote',{...request(x,all),mode:'text'},400);
  assert.equal((await x.read()).paid.history.length,0);
  assert.equal(x.records.length,0);
});

test('只把选中的标题交给模型，原始无字流程与长条幅保持独立',async t=>{
  const x=await setup(t);
  const heading=wordsFrom(design,'heading');
  const q=(await x.work('paidQuote',request(x,heading))).paid.history[0];
  assert.match(q.prompt,/底部四分之一/);
  assert.ok(!q.prompt.includes(design.activity)&&!q.prompt.includes(design.date));
  await x.work('paidCancel',{id:q.id});
  const previous=await x.quote('base');
  assert.equal(previous.pictureText,undefined);
  assert.match(previous.prompt,/无字/);
  await x.work('paidCancel',{id:previous.id});
  const banner=(await x.work('createItem',{materialId:'banner'})).state.items.at(-1);
  await x.work('saveDraft',{itemId:banner.id,version:0,design});
  await x.work('paidQuote',{...request(x,all),item:banner.id},400);
  assert.equal(x.records.length,0);
});

test('前后端对图内文字的判断相同，防止重影、还原已清空文字或把图内字冒充可编辑文字',()=>{
  const item={materialId:'poster',sizeIndex:0},ref={id:'a',version:1,ownerId:'owner'};
  for(const [kind,layers] of [['all',[]],['heading',['body','activity','date']],['clean',['title','subtitle','body','activity','date']]]){
    const pic=kind==='clean'?undefined:wordsFrom(design,kind);
    const result=onNewPicture(design,ref,pic);
    assert.deepEqual(client.onNewPicture(design,ref,pic),result);
    assert.ok(consistentWords(result));
    assert.deepEqual(clientLayout(item,result),layout(item,result));
    assert.deepEqual(layout(item,result).boxes.map(b=>b.layer),layers);
    if(pic)assert.ok(!consistentWords({...result,title:'新字'}));
  }
  const one=onNewPicture(design,ref,{kind:'all',words:{title:'只剩这个标题'}});
  assert.equal(one.activity,'');assert.equal(one.body,'');assert.equal(one.date,'');
  assert.equal(one.subtitle,'');assert.equal(layout(item,one).boxes.length,0);
  assert.equal(consistentWords({...one,background:null}),false);
  assert.equal(validWords({kind:'all',words:{title:'正题'},extra:true}),false);
  assert.equal(onNewPicture(one,null).pictureText,undefined);
});

test('含字海报和手册封面改规格不切字，手册不额外叠印模板标识，客户端和下载使用相同排版',async()=>{
  const server=await import('../src/studio/desk/artwork.ts');
  const browser=await import('../../../plugins/study-material-design/src/client/desk/artwork.ts');
  const designWithImage=onNewPicture({...design,fit:'cover'},{id:'real',version:1,ownerId:'owner'},all);
  assert.equal(designWithImage.fit,undefined);
  for(const [materialId,count] of [['poster',4],['handbook',2]]) {
    for(let sizeIndex=0;sizeIndex<count;sizeIndex++){
      const item={materialId,sizeIndex,versions:[]};
      const source=()=>'/test/art.png';
      const result=server.artwork(item,designWithImage,source);
      assert.deepEqual(browser.artwork(item,designWithImage,source),result);
      const json=JSON.stringify(result.root);
      assert.match(json,/"preserveAspectRatio":"xMidYMid meet"/);
      assert.doesNotMatch(json,/"tag":"text"|研学手册/);
      assert.ok(!json.includes(design.title));
    }
  }
});
