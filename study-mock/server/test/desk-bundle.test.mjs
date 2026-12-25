import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import sharp from 'sharp';
import { freshDesk } from './desk-fixture.mjs';

async function setup(t) {
  const desk = await freshDesk(t,{owner:true,memberRole:'admin',project:{activityDate:'2027-05-15'}});
  const {post,app,url,get,A} = desk;
  let doc = (await get()).json();
  async function send(command,payload) {
    const result = await post(doc.revision,command,payload);
    assert.equal(result.statusCode,200,result.body.slice(0,220));
    doc = result.json();
  }
  async function add(materialId,lock=false,extra={}) {
    await send('createItem',{materialId});
    const item = doc.state.items.at(-1);
    const target = {itemId:item.id,version:1};
    const design = {...item.versions[0].design,title:'湿地探索',...extra};
    await send('saveDraft',{...target,version:0,design});
    if (lock) {
      await send('submitReview',target);
      await send('commentReview',{...target,text:'COMMENT-12349',level:'suggestion'});
      await send('confirmSchool',{...target,confirmer:'合成代表',confirmedAt:Date.now(),evidence:'合成回执-INTERNAL-55671'});
      await send('lockFinal',target);
    }
    return {...target,status:lock?'locked':'editing'};
  }
  const download = (lines,mode='review',headers=A,extra={})=>app.inject({url:url+'/bundle',headers,method:'POST',
    payload:{actorId:doc.access.actorId,revision:doc.revision,mode,lines,...extra}});
  return {...desk,add,download,send,read:()=>doc};
}

test('审稿包只交付已选件，样张和单独下载完全一致，清单无内部信息',async t=>{
  const {add,download,read,app,url,A} = await setup(t);
  const one = await add('poster',true);
  await add('badge');
  const three = await add('handbook');
  const lines = [one,three];
  const res = await download(lines,'review',A,{prompt:'PROMPT-27654',draft:'DRAFT-72241',notes:'NOTES-10031'});
  assert.equal(res.statusCode,200,res.statusCode===200?'':res.body);
  const zip = await JSZip.loadAsync(res.rawPayload,{checkCRC32:true});
  const names = ['001-宣传海报-第1版-审稿.png','003-手册封面-第1版-审稿.png','审稿清单.csv'];
  assert.deepEqual(Object.keys(zip.files),names);
  for (const [index,line] of lines.entries()) {
    const {access,revision} = read();
    const single = await app.inject({url:url+'/sample',headers:A,method:'POST',payload:{...line,actorId:access.actorId,revision}});
    assert.equal(single.statusCode,200);
    assert.deepEqual(await zip.file(names[index]).async('nodebuffer'),single.rawPayload);
  }
  const rows = (await zip.file(names[2]).async('string')).trim().split('\r\n');
  assert.equal(rows.length,3);
  assert.match(rows[1],/已定稿.*001-宣传海报-第1版-审稿.png/);
  assert.match(rows[2],/草稿.*003-手册封面-第1版-审稿.png/);
  assert.doesNotMatch(rows.join(''),/COMMENT|INTERNAL|PROMPT|DRAFT|NOTES/);
});

test('改期不改变工作区版本，旧清单仍整单拒绝，重新确认后只交付有效终稿',async t=>{
  const {add,download,app,A,B,projectId,memberId} = await setup(t);
  const poster = await add('poster',true);
  const banner = await add('banner',true,{date:''});
  const badge = await add('badge');
  assert.equal((await download([banner,badge],'final')).statusCode,409);
  assert.equal((await download([banner,banner],'review')).statusCode,409);
  assert.equal((await download([banner],'final',B,{actorId:memberId})).statusCode,403);
  const changed = await app.inject({method:'PATCH',url:'/api/projects/'+projectId,headers:A,payload:{activityDate:'2027-06-01'}});
  assert.equal(changed.statusCode,200);
  for (const mode of ['review','final']) {
    const response = await download([poster,banner],mode);
    assert.equal(response.statusCode,409);
    assert.equal(response.headers['content-disposition'],undefined);
  }
  const result = await download([banner],'final');
  assert.equal(result.statusCode,200);
  assert.match(result.headers['content-type'],/^text\/csv/);
  assert.match(result.body,/研学条幅.*800 × 70 cm.*已定稿/);
  assert.doesNotMatch(result.body,/海报|胸牌|COMMENT|INTERNAL/);
});

test('浏览器收到文件后、保存前再次核对所选版本，已改版时拒绝',async t=>{
  const {add,send,download,A} = await setup(t);
  const item = await add('poster');
  const verify = ()=>download([item],'review',A,{verifyOnly:true});
  assert.equal((await verify()).statusCode,204);
  await send('saveDraft',{...item,design:{title:'春日湿地',background:null}});
  assert.equal((await verify()).statusCode,409);
});

for (const scenario of ['转出素材','改版','移除成员']) {
  test('生成审稿包期间'+scenario+'，全包中止，不能跳过受影响件',async t=>{
    const {add,download,assetStore,storage,workspaceStore,workspaceId,projectId,read,send} = await setup(t);
    const first = await add('poster');
    const logo = {id:'a_e913ad',ownerId:read().access.actorId,version:'2026-04-12T00:00:00Z'};
    const bytes = await sharp({create:{width:8,height:8,channels:3,background:'#11aaaa'}}).png().toBuffer();
    await storage.put('uploads-assets/'+logo.id+'.png',bytes,'image/png');
    await assetStore.create({
      id:logo.id,kind:'upload',filename:'PRIVATE-91238.png',contentType:'image/png',size:bytes.length,width:8,height:8,
      folderId:null,tags:[],ownerUserId:logo.ownerId,projectId,workspaceId,trashedAt:null,
      createdAt:logo.version,updatedAt:logo.version
    });
    const second = await add('badge',false,{logo});
    second.reviewedImages={itemId:second.itemId,version:second.version,logo};
    const local = storage.localPath.bind(storage);
    let change;
    storage.localPath = key=>{
      change ??= scenario==='改版' ? send('saveDraft',{...first,design:{title:'新版',background:null}})
        : scenario==='转出素材' ? assetStore.patch(logo.id,logo.ownerId,{projectId:'p_other'},[workspaceId])
        : workspaceStore.deleteMember(workspaceId,logo.ownerId);
      return local(key);
    };
    const res = await download([first,second]);
    assert.ok(change);
    await change;
    assert.equal(res.statusCode,scenario==='移除成员'?404:409);
    assert.equal(res.headers['content-disposition'],undefined);
  });
}

test('项目所有者单独登记实际交付的收件方与有效终稿，重开或改期后保留旧记录',async t=>{
  const {add,post,get,read,send,download,app,projectId,A,B,memberId} = await setup(t);
  const poster=await add('poster',true);
  const banner=await add('banner',true);
  const badge=await add('badge');
  const {revision,access,state}=read();
  const payload={expectedActorId:access.actorId,recipient:'校方教务处',lines:[poster,banner]};
  const register=(extra={},headers=A)=>post(revision,'recordDelivery',{...payload,...extra},headers);
  assert.equal((await register({expectedActorId:memberId},B)).statusCode,403);
  assert.equal((await register({expectedActorId:memberId})).statusCode,403);
  assert.equal((await register({recipient:'  '})).statusCode,400);
  assert.equal((await register({lines:[poster,badge]})).statusCode,409);
  assert.equal((await register({lines:[poster,{...banner,version:2}]})).statusCode,409);
  assert.equal((await register({lines:[poster,poster]})).statusCode,409);
  assert.deepEqual((await get()).json().state.deliveries??[],[]);
  await send('recordDelivery',payload);
  assert.equal((await register()).statusCode,409);
  const saved=(await get()).json().state;
  assert.deepEqual(saved.schoolConfirmations,state.schoolConfirmations);
  assert.deepEqual(saved.items,state.items);
  assert.deepEqual(saved.deliveries.map(({itemId,version,recipient,quantity})=>[itemId,version,recipient,quantity]),
    [[poster.itemId,1,'校方教务处',1],[banner.itemId,1,'校方教务处',1]]);
  const csv=await download([poster,banner],'final');
  assert.equal(csv.statusCode,200);
  assert.doesNotMatch(csv.body,/教务处/);
  await send('reopenFinal',{...banner,reason:'修改条幅'});
  const patch=await app.inject({method:'PATCH',url:'/api/projects/'+projectId,headers:A,payload:{activityDate:'2027-06-01'}});
  assert.equal(patch.statusCode,200);
  assert.equal((await post(read().revision,'recordDelivery',{...payload,lines:[poster]})).statusCode,409);
  assert.deepEqual((await get()).json().state.deliveries,saved.deliveries);
});

test('常见中文姓名和成本表述在 PNG 和整份 ZIP 中均禁止外发',async t=>{
  const {add,download,read,app,url,A} = await setup(t);
  const first=await add('handbook');
  for (const body of ['学生姓名为张三','人均成本为500元','学生姓名是合成甲','每人成本约五百元',
      '采购单价：200元/人','供应商结算价：120元/人','本团毛利：3000元','采 购单价 ２００ 元',
      '供应商结算：120元/人','采购金额：200元','毛利合计：3000元','地接结算每人128','采购共计350','供应商结算1,280.50元',
      '采购费用约为人民币三百元','供应商应付共计￥８８．５０','结算总额：1,500元',
      '人均毛利约一百元','净利润为2.5万元','采购（含税）每生九十元']) {
    const line=await add('poster',false,{body});
    line.reviewedText={itemId:line.itemId,version:line.version};
    const {access,revision}=read();
    const png=await app.inject({url:url+'/sample',headers:A,method:'POST',payload:{...line,actorId:access.actorId,revision}});
    for (const result of [png,await download([first,line])]) {
      assert.equal(result.statusCode,409,body);
      assert.equal(result.headers['content-disposition'],undefined);
      assert(!result.body.includes(body));
    }
  }
});

test('疑似个人或内部字样须逐件人工确认，不能沿用另一版的核对',async t=>{
  const {add,download,read,app,url,A} = await setup(t);
  const line=await add('poster',false,{body:'请核对姓名拼写和成本分析课程安排'});
  const {access,revision,proofs}=read();
  const check=async (reviewedText,status)=>{
    const payload={...line,reviewedText,actorId:access.actorId,revision};
    const png=await app.inject({url:url+'/sample',headers:A,method:'POST',payload});
    assert.equal(png.statusCode,status);
    assert.equal((await download([payload])).statusCode,status);
  };
  await check(undefined,409);
  assert.ok(proofs[line.itemId].issues.some(i=>i.code==='text-privacy' && i.layer==='body'));
  await check({itemId:line.itemId,version:2},409);
  await check({itemId:line.itemId,version:1},200);
});

test('改期后整套下载要先复核，不能直接交付旧日期',async t=>{
  const {add,download,send,read}=await setup(t);
  const one=await add('poster');
  await send('saveBrief',{version:read().brief.version,edits:{activityDate:'2027-06-15'},confirm:true});
  const res=await download([one],'review');
  assert.equal(res.statusCode,409);
  assert.match(res.body,/facts_changed/);
});

test('仅提及敏感业务主题须核对文字，普通校方收费与人数可直接下载', async t=>{
  const {add,download,read,app,url,A} = await setup(t);
  const topics=['采购流程体验课','供应商结算规则讲解','毛利分析课'];
  const lines=[];
  for (const body of topics) lines.push(await add('poster',false,{body}));
  const school=await add('poster',false,{body:'校方活动费：200元/人，含午餐，师生共120人'});
  const {access,revision,proofs}=read();
  const sample=line=>app.inject({url:url+'/sample',headers:A,method:'POST',payload:{...line,actorId:access.actorId,revision}});
  for (const line of lines) {
    assert.equal((await sample(line)).statusCode,409);
    assert.ok(proofs[line.itemId].issues.some(i=>i.code==='text-privacy' && i.layer==='body'));
    assert.equal((await download([school,line])).statusCode,409);
    line.reviewedText={itemId:line.itemId,version:line.version};
  }
  assert.equal((await sample(school)).statusCode,200);
  assert.equal((await sample(lines[0])).statusCode,200);
  assert.equal((await download([school,...lines])).statusCode,200);
});
