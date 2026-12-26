/** 场景插图：方向的场景、构图和配色都要进入稿面，旧稿画面不变。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { artwork } from '../src/studio/desk/artwork.ts';
import { illustration, illustrationOf, illustrations } from '../src/studio/desk/scenes.ts';
import { SCENE_TYPES } from '../src/studio/desk/directiongen.ts';
import { withCoast } from '../src/studio/desk/coast.ts';
import { layout, switchTemplate } from '../src/studio/desk/layout.ts';
import { freshDesk } from './desk-fixture.mjs';

const palette=['#1f4e5f','#c2602a','#f7f1e3'];
const tree=(materialId,design,item={})=>JSON.stringify(artwork({materialId,sizeIndex:0,versions:[],...item},
  {title:'主题',background:null,palette,...design},()=>'https://fixtures.invalid/x.png'));

test('每种受控场景都有各自的插图，未知场景用通用插图',()=>{
  assert.deepEqual(illustrations.filter(name=>name!=='通用'),[...SCENE_TYPES]);
  assert.equal(new Set(illustrations.map(name=>JSON.stringify(illustration(name,palette)))).size,illustrations.length);
  assert.equal(illustrationOf(undefined),'通用');
  assert.equal(illustrationOf('海岸'),'通用');
  assert.doesNotMatch(illustrations.map(name=>JSON.stringify(illustration(name,palette))).join(),/NaN|undefined/);
});

test('场景、构图、配色任一不同，稿面就不同，且不再带出旧的灯塔和湖景',()=>{
  const base=tree('poster',{template:'ridge',illustration:'城市人文'});
  for (const change of [{template:'orbit'},{template:'folio'},{illustration:'科学探索'},{palette:['#174e3a','#397548','#f8f6df']}])
    assert.notEqual(tree('poster',{template:'ridge',illustration:'城市人文',...change}),base);
  for (const template of ['ridge','orbit','folio']) assert.doesNotMatch(tree('poster',{template,illustration:'通用'}),/#a4d9cc|#ffe9ac|#79b8a8|#ffcf75/);
});

test('换模板保留场景插图，改用固定插画则撤下',()=>{
  const design={title:'主题',background:null,template:'ridge',illustration:'城市人文'};
  assert.equal(switchTemplate(design,'orbit').illustration,'城市人文');
  assert.equal(switchTemplate(design,'orbit').sceneless,undefined);
  assert.equal(withCoast(design,1).illustration,undefined);
});

test('新胸牌不印制作术语，旧胸牌画面不变',()=>{
  assert.doesNotMatch(tree('badge',{template:'ridge'},{plainBadge:true}),/胸牌母版/);
  assert.match(tree('badge',{template:'ridge'}),/胸牌母版/);
});

test('证书可建稿保存，文字不压固定版心，非法插图被拒绝',async t=>{
  const {post}=await freshDesk(t,{owner:true});
  const created=await post(0,'createItem',{materialId:'certificate'});
  assert.equal(created.statusCode,200,created.body);
  const item=created.json().state.items[0];
  const save=patch=>post(1,'saveDraft',{itemId:item.id,version:0,design:{title:'沿着海河读天津',background:null,template:'ridge',...patch}});
  for (const patch of [{illustration:'灯塔'},{illustration:'通用',sceneless:true},{illustration:'通用',coast:0}])
    assert.equal((await save(patch)).statusCode,400);
  const saved=await save({illustration:'城市人文'});
  assert.equal(saved.statusCode,200,saved.body);
  const {design}=saved.json().state.items[0].versions.at(-1);
  const title=layout(item,design).boxes.find(b=>b.layer==='title');
  assert.ok(title.top>380 && !title.overflow);
});

test('浏览器与服务端的绘图文件逐字一致',()=>{
  const read=(root,file)=>readFileSync(new URL(root+file+'.ts',import.meta.url),'utf8');
  for (const file of ['scenes','artwork','layout','coast','transfer','factBindings','framing','palette','pictureText','sampleName'])
    assert.equal(read('../../../plugins/study-material-design/src/client/desk/',file),read('../src/studio/desk/',file),file);
});
