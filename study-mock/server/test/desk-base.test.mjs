import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshDesk } from './desk-fixture.mjs';

test('显式启用后只列获准项目，旧链接和撤权后访问均被拒绝', async t => {
  const { app, projectId, A, B, get, open, url, projectStore } = await freshDesk(t);
  const disabled = open(false);
  const flag = '/api/studio/desk';
  assert.deepEqual((await disabled.inject(flag)).json(), {enabled:false});
  assert.equal((await disabled.inject({url,headers:A})).statusCode,404);
  assert.deepEqual((await app.inject(flag)).json(), {enabled:true});
  const list = async headers => (await app.inject({url:flag+'/projects',headers})).json().projects;
  assert.deepEqual((await list(A)).map(p=>p.projectId), [projectId]);
  assert.deepEqual(await list(B), []);
  const response = await get();
  assert.match(response.headers['cache-control'], /no-store/);
  const desk = response.json();
  assert.equal(desk.project.school,'阳光小学');
  assert.equal(desk.access.role,'tenant');
  assert.equal(desk.revision,0);
  assert.deepEqual(desk.state,{});
  assert.equal((await get(B)).statusCode,404);
  await projectStore.deleteProject(projectId);
  assert.equal((await get()).statusCode,404);
});

test('两个服务实例提交同版只成功一次，未证明、越权或整体替换均不写入',async t => {
  const {app,open,url,A,B,get,post} = await freshDesk(t);
  const other = open();
  const write = headers => post(0,'setLayout',{layout:'grid'},headers);
  assert.equal((await write(B)).statusCode,404);
  assert.equal((await write({...A,'x-yx-actor':'agent'})).statusCode,403);
  assert.equal((await post(0,'replace',{state:{approved:true}})).statusCode,400);
  const responses = await Promise.all([write(A),other.inject({
    method:'POST',url,headers:A,payload:{revision:0,command:'setLayout',payload:{layout:'list'}},
  })]);
  assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
  assert.equal(responses.find(r=>r.statusCode===409).json().error,'revision_conflict');
  const saved = responses.find(r=>r.statusCode===200).json();
  assert.equal(saved.revision,1);
  assert.deepEqual((await get()).json().state,saved.state);
  assert.deepEqual((await open().inject({url,headers:A})).json().state,saved.state);
  assert.equal((await app.inject({url:'/api/studio/desk/projects',headers:A})).json().projects[0].deskUpdatedAt,saved.updatedAt);
});

test('团队只读成员无法保存，失去权限后列表、详情和原缩略图均不可读', async t => {
  const {app,get,post,A,B,assetStore,storage,workspaceId,workspaceStore,memberId,projectId} =
    await freshDesk(t,{owner:true,memberRole:'viewer'});
  const owner = (await get()).json().access;
  assert.equal(owner.role,'owner');
  assert.equal((await get(B)).json().access.canWrite,false);
  assert.equal((await post(0,'setLayout',{layout:'list'},B)).statusCode,403);
  const image = {
    id:'a_abc123',kind:'upload',filename:'湿地.png',contentType:'image/png',size:3,width:1,height:1,
    folderId:null,tags:[],ownerUserId:owner.actorId,projectId,workspaceId,trashedAt:null,
    createdAt:'2026-05-01T00:00:00Z',updatedAt:'2026-05-01T00:00:00Z',
  };
  await storage.put('uploads-assets/a_abc123.png',Buffer.from('png'),'image/png');
  await assetStore.create(image);
  await assetStore.create({...image,id:'a_abc124',projectId:'p_other'});
  await assetStore.create({...image,id:'a_abc125',trashedAt:'2026-05-02T00:00:00Z'});
  const {assets} = (await get(B)).json();
  assert.deepEqual(assets.map(a=>a.id),[image.id]);
  assert.equal(assets[0].ownerId,owner.actorId);
  const view = headers => app.inject({url:assets[0].url.slice('/study'.length),headers});
  assert.equal((await view(B)).body,'png');
  await workspaceStore.deleteMember(workspaceId,memberId);
  assert.equal((await get(B)).statusCode,404);
  assert.deepEqual((await app.inject({url:'/api/studio/desk/projects',headers:B})).json().projects,[]);
  assert.equal((await view(B)).statusCode,404);
  assert.equal((await view(A)).statusCode,200);
  await assetStore.patch(image.id,owner.actorId,{filename:'变更.png'},[workspaceId]);
  assert.equal((await view(A)).statusCode,404);
});
