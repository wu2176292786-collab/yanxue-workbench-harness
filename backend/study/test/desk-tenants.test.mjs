import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pilot } from './desk-pilot-fixture.mjs';

const flag = '/api/studio/desk';
const list = flag + '/projects';
const other = ['t_bbbbbbbbbbbbbbbb', 'inst_2222222222222222'];
const layout = layout => ({ revision: 0, command: 'setLayout', payload: { layout } });

test('全员桌面按租户隔离项目、编辑、素材和目录，停机再开仍保留各自的稿', async t => {
  const { app, open, request, signed, projectId, url, store, deps } = await pilot(t, { allTenants: true });
  const second = (path, body) => app.inject(request(path, body, ...other));
  const added = await app.inject({
    url: '/api/projects', method:'POST', headers:{authorization:request(url, undefined, ...other).headers.authorization},
    payload:{ name:'另一所学校的活动' },
  });
  assert.equal(added.statusCode, 201, added.body);
  const id = added.json().project.projectId;
  const otherUrl = '/api/projects/' + id + '/studio/desk';
  for (const [fetch, own, foreign, pid] of [[signed, url, otherUrl, projectId],[second, otherUrl, url, id]]) {
    assert.deepEqual((await fetch(flag)).json(), {enabled:true, hidden:false});
    assert.deepEqual((await fetch(list)).json().projects.map(p=>p.projectId),[pid]);
    assert.equal((await fetch(own)).json().access.role,'owner');
    assert.equal((await fetch(foreign)).statusCode,404);
    assert.equal((await fetch(foreign, layout('list'))).statusCode,404);
    assert.equal((await fetch(own, {revision:0, command:'submitGeneration', payload:{}})).statusCode,403);
  }
  const writes = await Promise.all([signed(url,layout('grid')),second(otherUrl,layout('list'))]);
  for (const r of writes) assert.equal(r.statusCode,200,r.body);
  assert.equal((await signed(url,layout('list'))).statusCode,409);
  const version='2026-12-01T00:00:00Z';
  const image={id:'a_abc123',kind:'upload',filename:'项目底图.png',contentType:'image/png',size:3,width:1,height:1,
    folderId:null,tags:[],ownerUserId:null,tenantId:other[0],projectId:id,workspaceId:null,
    trashedAt:null,createdAt:version,updatedAt:version};
  await deps.storage.put('tenants/t_bbbbbbbbbbbbbbbb/assets/a_abc123.png',Buffer.from('png'),'image/png');
  await deps.assetStore.create(image);
  const assets=(await second(otherUrl)).json().assets;
  assert.equal(assets.length,1);
  const imagePath=assets[0].url.slice('/study'.length);
  assert.equal((await second(imagePath)).body,'png');
  assert.equal((await signed(imagePath)).statusCode,404);
  assert.equal((await signed(imagePath.replace(id,projectId))).statusCode,404);
  assert.deepEqual((await signed(url)).json().assets,[]);
  await app.close();
  const restored = open();
  assert.equal((await restored.inject(request(url))).json().state.layout,'grid');
  assert.equal((await restored.inject(request(otherUrl,undefined,...other))).json().state.layout,'list');
  await store.patchProject(id,{workspaceId:'team'});
  assert.deepEqual((await restored.inject(request(list,undefined,...other))).json().projects,[]);
  assert.equal((await restored.inject(request(otherUrl,undefined,...other))).statusCode,404);
  // Even if a project changes hands, its previous tenant's draft stays private.
  await store.patchProject(id,{workspaceId:null,tenantId:'t_aaaaaaaaaaaaaaaa'});
  assert.equal((await restored.inject(request(otherUrl))).json().revision,0);
});

test('全员目录、项目与写入拒绝代理冒充、签名替换、重放和预热身份', async t => {
  const { app, A, C, request, url, get } = await pilot(t,{ allTenants:true });
  for(const path of [flag,list,url]) {
    const inputs=[
      {url:path, headers:{...A,'x-yx-actor':'user'}},
      request(path), request(path), request(path, undefined,'__prewarm__','inst_1111111111111111'),
    ];
    inputs[1].headers.authorization=C.authorization;
    inputs[2].headers['x-yx-actor']='agent';
    for(const input of inputs) {
      const r=await app.inject(input);
      if (path===flag && r.statusCode===200) assert.deepEqual(r.json(),{enabled:false,hidden:true});
      else assert.ok([401,404].includes(r.statusCode),r.body);
    }
  }
  const once=request(list);
  assert.equal((await app.inject(once)).statusCode,200);
  assert.equal((await app.inject(once)).statusCode,404);
  const forged=request(url,layout('grid'));
  forged.payload=Buffer.from(JSON.stringify(layout('list')));
  assert.equal((await app.inject(forged)).statusCode,404);
  assert.equal((await get()).json().revision,0);
});

test('全员桌面拒绝与试点混用、无效签名配置、相对路径与开发环境', async t => {
  const { deps, buildApp, dir }=await pilot(t,{ allTenants:true });
  const served = join(process.env.YX_DATA_DIR, 'files');
  mkdirSync(served,{recursive:true});
  symlinkSync(served,join(dir,'uploads'));
  const privateDb=process.env.YX_DESK_DB;
  try {
    process.env.YX_DESK_DB=join(dir,'uploads','desk.sqlite');
    assert.throws(()=>buildApp(deps), /独立私有数据库/);
  } finally {
    process.env.YX_DESK_DB=privateDb;
  }
  for(const [name,value] of Object.entries({
    YX_DESK_TENANT_MODE:'true', YX_DESK_PILOT_TENANT:'t_aaaaaaaaaaaaaaaa', YX_DESK_PILOT_INSTANCE:'inst_1111111111111111',
    YX_DESK_DB:'desk.db', NODE_ENV:'test', YX_BROWSER_PROOF_KEY:'', YX_LOCAL_TRUST_BROWSER:'1',
  })) {
    const before=process.env[name];
    try {
      process.env[name]=value;
      assert.throws(()=>buildApp(deps), /YX_DESK_TENANT_MODE/,name);
    } finally {
      if (before===undefined) delete process.env[name]; else process.env[name]=before;
    }
  }
});

test('试点换用租户键库后仅原租户和原实例可打开，保留浏览器证明与原稿', async t => {
  const { app, request, signed, url, buildApp, deps, dir } = await pilot(t, { allTenants: true });
  const saved = (await signed(url, layout('grid'))).json();
  await app.close();
  const env = process.env;
  const pin = {
    YX_DESK_TENANT_MODE: 'pilot',
    YX_DESK_PILOT_TENANT: 't_aaaaaaaaaaaaaaaa',
    YX_DESK_PILOT_INSTANCE: 'inst_1111111111111111',
  };
  const previous = Object.fromEntries(Object.keys(pin).map(name => [name, env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete env[name];
      else env[name] = value;
    }
  });
  Object.assign(env, pin);
  const restricted = buildApp(deps);
  t.after(() => restricted.close());
  const read = async () => (await restricted.inject(request(url))).json();
  assert.deepEqual((await read()).state, saved.state);
  assert.equal((await read()).revision, 1);
  for (const [tenant, instance] of [[other[0], pin.YX_DESK_PILOT_INSTANCE], [pin.YX_DESK_PILOT_TENANT, other[1]], other]) {
    const call = (path, body) => restricted.inject(request(path, body, tenant, instance));
    assert.equal((await call(flag)).json().enabled, false);
    assert.equal((await call(list)).statusCode, 404);
    assert.equal((await call(url)).statusCode, 404);
    assert.equal((await call(url, { ...layout('list'), revision: 1 })).statusCode, 404);
  }
  const unsigned = request(flag);
  delete unsigned.headers['x-yx-browser-proof'];
  assert.equal((await restricted.inject(unsigned)).json().enabled, false);
  assert.deepEqual((await read()).state, saved.state);
  for (const [name, value] of Object.entries({
    YX_DESK_PILOT_TENANT: other[0], YX_DESK_PILOT_INSTANCE: '', YX_DESK_DB: join(dir, 'absent.sqlite'),
  })) {
    const old = env[name];
    env[name] = value;
    try { assert.throws(() => buildApp(deps), /YX_DESK_TENANT_MODE/); }
    finally { env[name] = old; }
  }
});

test('方向缓存按租户域键隔离：缓存行键是 t_…:p_…，不是裸项目号', async t => {
  const { app, signed, url } = await pilot(t, { allTenants: true });
  const doc = (await signed(url)).json();
  assert.equal(doc.directions.length, 3);
  assert.equal(doc.directionsMeta.source, 'fallback', '未配置文字模型时按静态兜底卡解析');
  for (const d of doc.directions) {
    assert.equal(d.art, 'typography');
    assert.ok(!('scene' in d), '动态方向不带场景键');
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(process.env.YX_DESK_DB, { readOnly: true });
  try {
    const rows = db.prepare('SELECT project FROM direction_cache').all();
    assert.equal(rows.length, 1);
    assert.match(String(rows[0].project), /^t_aaaaaaaaaaaaaaaa:p_[A-Za-z0-9]+$/);
  } finally {
    db.close();
  }
  await app.close();
});
