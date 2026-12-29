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

test('审稿人可以锁定，但不能下载。换号、代理、旧版与移除件不能交付',async t=>{
  const {download,post,A,B,memberId,itemId} = await poster(t,{owner:true,memberRole:'admin',project:{activityDate:'2027-05-15'}});
  const target = {itemId,version:1};
  assert.equal((await download(B,{actorId:memberId})).statusCode,403);
  assert.equal((await download(A,{actorId:memberId})).statusCode,403);
  assert.equal((await download({...A,'x-yx-actor':'agent'})).statusCode,403);
  assert.equal((await post(2,'submitReview',target)).statusCode,200);
  assert.equal((await post(3,'confirmSchool',{...target,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成校方回执'})).statusCode,200);
  assert.equal((await post(4,'lockFinal',target,B)).statusCode,200);
  assert.equal((await download(B,{actorId:memberId,revision:5})).statusCode,403);
  assert.equal((await download(A,{revision:5})).statusCode,200);
  const reopened=await post(5,'reopenFinal',{...target,reason:'日期调整'});
  assert.equal(reopened.statusCode,200);
  const copyId=reopened.json().state.items[1].id;
  assert.notEqual(copyId,itemId);
  assert.equal((await download(A,{revision:5})).statusCode,409);
  assert.equal((await download(A,{revision:6,version:2})).statusCode,409);
  assert.equal((await download(A,{revision:6})).statusCode,200);
  assert.equal((await post(6,'removeItem',target)).statusCode,409);
  assert.equal((await post(6,'removeItem',{itemId:copyId,version:1})).statusCode,200);
  assert.equal((await download(A,{revision:7,itemId:copyId})).statusCode,409);
  assert.equal((await download(A,{revision:7})).statusCode,200);
});

test('成本、内部备注、评语、提示词、旧草稿和其他项目素材改变时，导出的全部字节保持相同',async t=>{
  const {doc,post,download,itemId,assetStore,projectId,workspaceId,A} = await poster(t);
  const baseline = await download();
  assert.equal(baseline.statusCode,200);
  process.env.YX_DESK_TEST_PRICES='76231,3,5';
  t.after(()=>{delete process.env.YX_DESK_TEST_PRICES});
  const payload = {itemId,version:1};
  const quote = await post(2,'quoteGeneration',{mode:'single',visualVersion:0,
    lines:[{...payload,model:'ink',quantity:1,useReference:false}]});
  assert.equal(quote.json().state.quotes[0].cap,76231);
  await assetStore.create({
    id:'a_ccaf01',kind:'upload',filename:'UNLICENSED-16342.png',contentType:'image/png',width:2,height:2,size:25,
    folderId:null,tags:[],ownerUserId:doc.access.actorId,projectId:projectId+'-other',workspaceId,trashedAt:null,
    createdAt:'2026-04-01T00:00:00Z',updatedAt:'2026-04-01T00:00:00Z'
  });
  assert.equal((await post(3,'submitReview',payload)).statusCode,200);
  assert.equal((await post(4,'commentReview',{...payload,level:'suggestion',text:'COMMENT-98013'})).statusCode,200);
  const second = await download(A,{revision:5,notes:'NOTES-81023',prompt:'PROMPT-56712',draft:{title:'DRAFT-32479'}});
  assert.equal(second.statusCode,200);
  assert.equal(second.headers['content-disposition'],baseline.headers['content-disposition']);
  assert.deepEqual(second.rawPayload,baseline.rawPayload);
});

async function withLogo(t,height=8) {
  const desk = await poster(t);
  const {doc,itemId,projectId,workspaceId,assetStore,storage,post,A,download} = desk;
  const logo = {id:'a_cdb201',ownerId:doc.access.actorId,version:'2026-04-12T00:00:00Z'};
  const bytes = await sharp({create:{width:8,height,channels:3,background:'#ff00ff'}})
    .withExif({IFD0:{ImageDescription:'FORBIDDEN-81235'}}).png().toBuffer();
  await storage.put('uploads-assets/'+logo.id+'.png',bytes,'image/png');
  await assetStore.create({
    id:logo.id,kind:'upload',filename:'PRIVATE-91238.png',contentType:'image/png',size:bytes.length,width:8,height,
    folderId:null,tags:[],ownerUserId:logo.ownerId,projectId,workspaceId,trashedAt:null,
    createdAt:logo.version,updatedAt:logo.version
  });
  const save = {itemId,version:1,design:{title:'研学 <A> & B',background:null,logo}};
  assert.equal((await post(2,'saveDraft',save)).statusCode,200);
  return {...desk,logo,save,sample:()=>download(A,{revision:3,version:2,reviewedImages:{itemId,version:2,logo}})};
}

test('内联获准标识并清除原图元数据，生成期间素材转出项目则不发文件',async t=>{
  const {storage,assetStore,logo,sample,workspaceId} = await withLogo(t);
  const result = await sample();
  assert.equal(result.statusCode,200);
  const pixel = await sharp(result.rawPayload).extract({left:1050,top:145,width:1,height:1}).removeAlpha().raw().toBuffer();
  assert.deepEqual([...pixel],[255,0,255]);
  assert.equal(result.rawPayload.includes('FORBIDDEN-81235'),false);
  const path = storage.localPath.bind(storage);
  let revoke;
  storage.localPath = key=>{
    revoke ??= assetStore.patch(logo.id,logo.ownerId,{projectId:'p_other'},[workspaceId]);
    return path(key);
  };
  const rejected = await sample();
  assert.ok(revoke);
  await revoke;
  assert.equal(rejected.statusCode,409);
  assert.equal(rejected.headers['content-disposition'],undefined);
  assert.equal((await sample()).statusCode,409);
});

test('取图期间另行保存或撤销成员权限，发件前复查均中止',async t=>{
  for (const scenario of ['save','revoke']) {
    const {storage,workspaceStore,workspaceId,post,save,logo,sample} = await withLogo(t);
    const path = storage.localPath.bind(storage);
    let change;
    storage.localPath = key=>{
      change ??= scenario==='save' ? post(3,'saveDraft',{...save,version:2})
        : workspaceStore.deleteMember(workspaceId,logo.ownerId);
      return path(key);
    };
    const res = await sample();
    assert.ok(change);
    const changed = await change;
    if (scenario==='save') assert.equal(changed.statusCode,200);
    assert.equal(res.statusCode,scenario==='save' ? 409 : 404);
    assert.equal(res.headers['content-disposition'],undefined);
  }
});

test('四类审稿图的像素比例等于所选规格，文件名标明母版和封面',async t=>{
  const {post,download,A} = await poster(t);
  let revision=2;
  for (const [materialId,sizeIndex,label,w,h] of [
    ['poster',3,'宣传海报',420,594],['badge',0,'胸牌母版',70,100],
    ['handbook',0,'手册封面',148,210],['banner',7,'条幅',800,70],
  ]) {
    const item = (await post(revision++,'createItem',{materialId,sizeIndex})).json().state.items.at(-1);
    assert.equal((await post(revision++,'saveDraft',{itemId:item.id,version:0,design:{title:'湿地探索',background:null}})).statusCode,200);
    const res = await download(A,{itemId:item.id,revision});
    assert.equal(res.statusCode,200);
    const {width,height} = await sharp(res.rawPayload).metadata();
    assert.equal(width*h,height*w,label);
    assert.ok(decodeURIComponent(res.headers['content-disposition']).includes(label+'-第1版-审稿.png'));
  }
});

test('活动资料改期后单件和打包一样暂停取件，错误不泄露活动资料原文',async t=>{
  const {post,download,A,itemId,app,projectId}=await poster(t,{owner:true,project:{activityDate:'2027-05-15'}});
  await post(2,'saveDraft',{itemId,version:1,design:{title:'海河研学',background:null,date:'2027-05-15'}});
  const image=async activityDate=>{
    const result=await app.inject({method:'PATCH',url:'/api/projects/'+projectId,headers:A,payload:{activityDate}});
    assert.equal(result.statusCode,200);
    return download(A,{revision:3,version:2});
  };
  assert.equal((await image('2027-05-15')).statusCode,200);
  for (const date of ['2027-05-16','2027-06-23']) {
    const stale=await image(date);
    assert.equal(stale.statusCode,409);
    assert.equal(stale.json().error,'facts_changed');
    assert.equal(stale.headers['content-disposition'],undefined);
    assert.ok(!stale.body.includes(date));
  }
});

test('带标识和底图的审稿件逐层核对隐私，不能沿用另一件、旧版或其他素材的确认',async t=>{
  const {post,itemId,logo,download,A}=await withLogo(t);
  const design={title:'湿地探索',background:logo,logo};
  assert.equal((await post(3,'saveDraft',{itemId,version:2,design})).statusCode,200);
  const reviewed={itemId,version:3,logo,background:logo};
  const request=reviewedImages=>download(A,{revision:4,itemId,version:3,reviewedImages});
  for (const choice of [undefined,true,{...reviewed,logo:null},{...reviewed,background:null},
    {...reviewed,logo:{...logo,version:'other'}},{...reviewed,itemId:'other'},{...reviewed,version:2}]) {
    const res=await request(choice);
    assert.equal(res.statusCode,409);
    assert.equal(res.json().error,'image_review_required');
    assert.equal(res.headers['content-disposition'],undefined);
  }
  assert.equal((await request(reviewed)).statusCode,200);
});

test('打包不能绕过含图样张人工核对，确认仅对该件生效',async t=>{
  const {app,A,url,doc,itemId,logo,post}=await withLogo(t);
  const copy=(await post(3,'restoreCopy',{itemId,version:2})).json().state.items.at(-1);
  const first={itemId,version:2,status:'editing',reviewedImages:{itemId,version:2,logo}};
  const second={itemId:copy.id,version:1,status:'editing'};
  const bundle=reviewedImages=>app.inject({url:url+'/bundle',headers:A,method:'POST',payload:{
    actorId:doc.access.actorId,revision:4,mode:'review',lines:[first,{...second,reviewedImages}]}});
  const res=await bundle(first.reviewedImages);
  assert.equal(res.statusCode,409);
  assert.equal(res.json().error,'image_review_required');
  assert.equal((await bundle({itemId:copy.id,version:1,logo})).statusCode,200);
});

test('带国家码的联系方式和内部字段标签不能作为画面文字出件',async t=>{
  const {itemId,post,download,A}=await poster(t);
  const design={title:'海河探索',subtitle:'内部批注：核算中',body:'电话 +86 138-0000-1001',activity:'internal_cost: 7213',date:'prompt: INTERNAL',background:null};
  const saved=await post(2,'saveDraft',{itemId,version:1,design});
  const res=await download(A,{revision:3,version:2});
  assert.equal(res.statusCode,409);
  assert.equal(res.json().error,'external_content');
  const issues=saved.json().proofs[itemId].issues;
  assert.deepEqual(issues.filter(i=>['internal','personal'].includes(i.code)).map(i=>i.layer).sort(),
    ['activity','body','date','subtitle']);
});

test('图内文字审稿保留原比例，警示独占一栏，不压住原画上边缘',async t=>{
  const {post,download,A,logo,itemId}=await withLogo(t,12);
  const pictureText={kind:'all',words:{title:'海河研学'}};
  const design={title:'海河研学',pictureText,background:logo};
  const changed=await post(3,'saveDraft',{itemId,version:2,design}); assert.equal(changed.statusCode,200,changed.body.slice(0,180));
  const sample=await download(A,{revision:4,version:3,reviewedImages:{itemId,version:3,background:logo}});
  assert.equal(sample.statusCode,200);
  const {data,info:{width,height}}=await sharp(sample.rawPayload).removeAlpha().raw().toBuffer({resolveWithObject:true});
  assert.equal(width*3,height*2);
  const rgb=(x,y)=>[...data.subarray((x+y*width)*3,(x+y*width)*3+3)];
  assert.deepEqual(rgb(width-2,2),[16,37,75]);
  const boundary=Math.ceil(48/1000*width)+2;
  assert.deepEqual(rgb(Math.round(width/2),boundary),[255,0,255]);
  assert.deepEqual(rgb(Math.round(width/2),height-2),[255,0,255]);
  assert.ok(!sample.rawPayload.includes(Buffer.from('FORBIDDEN-81235')));
});

test('重存、复制和重新选用同一含字素材都不能抹去或替换原文，换图可重新排字',async t=>{
  const {post,get,doc,itemId,logo,download,A,assetStore,storage,projectId,workspaceId}=await withLogo(t,12);
  const {layout}=await import('../src/studio/desk/layout.ts');
  const {artwork}=await import('../src/studio/desk/artwork.ts');
  const pictureText={kind:'all',words:{title:'原文'}};
  const design={title:'原文',background:logo,pictureText};
  const payload={itemId,version:3,expectedActorId:doc.access.actorId};
  assert.equal((await post(3,'saveDraft',{itemId,version:2,design})).statusCode,200);
  for(const cmd of ['saveDraft','copyDraft']){
    for(const changed of [
      {title:'原文',background:logo},
      {...design,title:'改字',pictureText:{kind:'all',words:{title:'改字'}}},
      {...design,pictureText:{kind:'heading',words:{title:'原文'}}},
    ]){
      const res=await post(4,cmd,{...payload,design:changed});
      assert.equal(res.statusCode,409);
      assert.equal(res.json().error,'image_words_fixed');
    }
  }
  const read=(await get()).json();
  assert.equal(read.revision,4);
  assert.equal(read.state.items.length,1);
  const save=await post(4,'saveDraft',{...payload,design:{...design,fit:'cover'}});
  assert.equal(save.statusCode,200);
  const copy=await post(5,'copyDraft',{...payload,design});
  assert.equal(copy.statusCode,200);
  const copies=copy.json().state.items;
  assert.equal(copies.length,2);
  for(const item of copies){
    const {design:d,version}=item.versions.at(-1);
    assert.deepEqual(d.pictureText,pictureText);
    assert.equal(d.fit,undefined);
    assert.deepEqual(layout(item,d).boxes,[]);
    const svg=JSON.stringify(artwork(item,d,()=>'/test.png').root);
    assert.match(svg,/"preserveAspectRatio":"xMidYMid meet"/);
    assert.doesNotMatch(svg,/"tag":"text"|原文/);
    const sample=await download(A,{revision:6,itemId:item.id,version,reviewedImages:{itemId:item.id,version,background:logo}});
    assert.equal(sample.statusCode,200);
  }
  const plain={...logo,id:'a_cdb202'};
  const bytes=await sharp({create:{width:8,height:12,channels:3,background:'#0000ff'}}).png().toBuffer();
  await storage.put('uploads-assets/'+plain.id+'.png',bytes,'image/png');
  await assetStore.create({id:plain.id,kind:'upload',filename:'plain.png',contentType:'image/png',
    size:bytes.length,width:8,height:12,folderId:null,tags:[],ownerUserId:plain.ownerId,
    projectId,workspaceId,trashedAt:null,createdAt:plain.version,updatedAt:plain.version});
  const next=await post(6,'saveDraft',{itemId,version:4,design:{title:'新标题',background:plain}});
  assert.equal(next.statusCode,200);
  const item=next.json().state.items[0];
  const latest=item.versions.at(-1).design;
  assert.equal(latest.pictureText,undefined);
  assert.deepEqual(layout(item,latest).boxes.map(b=>b.layer),['title']);
  for(const [cmd,version] of [['saveDraft',5],['copyDraft',3]]){
    const retry=await post(7,cmd,{...payload,version,design:{title:'新标题',background:logo}});
    assert.equal(retry.statusCode,409);
  }
});
