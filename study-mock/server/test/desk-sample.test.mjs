import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { freshDesk } from './desk-fixture.mjs';

async function poster(t, options={owner:true,memberRole:'editor'}) {
  const desk = await freshDesk(t,options);
  const {app,post,url,A} = desk;
  const created = (await post(0,'createItem',{})).json();
  const itemId = created.state.items[0].id;
  const save = {itemId,version:0,design:{title:'海河研学',background:null}};
  const doc = (await post(1,'saveDraft',save)).json();
  const input = {actorId:doc.access.actorId,revision:doc.revision,itemId,version:1};
  const download = (headers=A,patch={})=>app.inject({method:'POST',url:url+'/sample',headers,payload:{...input,...patch}});
  return {...desk,doc,itemId,download};
}

test('未定稿且仍有校稿警示，也能下载当前版的带标记海报，不改变工作区',async t=>{
  const {download,get,doc,itemId} = await poster(t);
  assert.ok(doc.proofs[itemId].blocked);
  const res = await download();
  assert.equal(res.statusCode,200,res.statusCode===200?'':res.body);
  assert.match(res.headers['cache-control'],/no-store/);
  assert.match(res.headers['content-type'],/^image\/png/);
  assert.equal(decodeURIComponent(res.headers['content-disposition']),"attachment; filename*=UTF-8''001-宣传海报-第1版-审稿.png");
  const {width,height,exif,xmp} = await sharp(res.rawPayload).metadata();
  assert.equal(width/height,2/3);
  assert.ok(width>=1000);
  assert.equal(exif,undefined);
  assert.equal(xmp,undefined);
  assert.equal((await get()).json().revision,doc.revision);
});
