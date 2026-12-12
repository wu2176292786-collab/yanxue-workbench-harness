import './suite-env.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/db/pool.ts';
const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));

const { buildApp } = await import('../src/app.ts');
const { LocalStorageDriver, CosStorageDriver } = await import('../src/storage/index.ts');
const { JsonlAssetStore, PostgresAssetStore } = await import('../src/assets/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { config, FILES_DIR } = await import('../src/config.ts');
// Same database convention as pg-store.test.mjs; ASSET_TEST_DATABASE_URL kept as an alias.
const TEST_DATABASE_URL = process.env.YX_TEST_DATABASE_URL ?? process.env.ASSET_TEST_DATABASE_URL;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
  'base64',
);

async function fixture(t, driver = 'jsonl') {
  const dir = await mkdtemp(join(tmpdir(), 'yx-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'assets.jsonl');
  let assetStore;
  if (driver === 'jsonl') assetStore = new JsonlAssetStore(path);
  if (driver === 'postgres') {
    const schema = 'asset_test_' + randomUUID().replaceAll('-', '');
    const root = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await root.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: TEST_DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    t.after(async () => {
      await pool.end();
      await root.query(`DROP SCHEMA ${schema} CASCADE`);
      await root.end();
    });
    await runMigrations(pool, migrationsDir);
    assetStore = new PostgresAssetStore(pool);
  }
  const authStore = new MemoryAuthStore();
  for (const id of ['alice', 'bob']) {
    await authStore.createUser({ id, phone: id, name: id, org: '', createdAt: Date.now() });
    await authStore.createSession({ token: id, userId: id, expiresAt: Date.now() + 60_000 });
  }
  const app = buildApp({
    assetStore,
    authStore,
    storage: new LocalStorageDriver(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  t.after(() => app.close());
  const req = (method, url, payload, owner = 'alice', headers = {}) =>
    app.inject({
      method,
      url,
      payload,
      headers: { ...(owner && { authorization: 'Bearer ' + owner }), ...headers },
    });
  const upload = async (fields = {}, data = png, mime = 'image/png', owner = 'alice') => {
    const form = new FormData();
    form.set('file', new Blob([data], { type: mime }), '湿地_100%.png');
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    const request = new Request('http://localhost', { method: 'POST', body: form });
    return req('POST', '/api/assets/upload', Buffer.from(await request.arrayBuffer()), owner, {
      'content-type': request.headers.get('content-type'),
    });
  };
  return { req, upload, path, assetStore };
}
function checked(response, status) {
  assert.equal(response.statusCode, status, response.body);
  return response.json();
}

for (const driver of ['jsonl', 'postgres'])
  test(
    `${driver}: upload, search, permission, folders, trash and purge through buildApp`,
    { skip: driver === 'postgres' && !TEST_DATABASE_URL },
    async (t) => {
      const prior = config.auth.required;
      config.auth.required = true;
      t.after(() => {
        config.auth.required = prior;
      });
      const { req, upload, path } = await fixture(t, driver);
      checked(await req('GET', '/api/assets', undefined, null), 401);
      const folder = checked(await req('POST', '/api/assets/folders', { name: '照片' }), 201).folder;
      const fid = '/api/assets/folders/' + folder.id;
      const child = checked(
        await req('POST', '/api/assets/folders', { name: '春天', parentId: folder.id }),
        201,
      ).folder;
      checked(await req('PATCH', fid, { parentId: child.id }), 409);
      checked(await req('DELETE', fid), 409);
      checked(await req('DELETE', '/api/assets/folders/' + child.id), 200);
      const a = checked(await upload({ tags: '[" Bird ","bird","湿地"]', folderId: folder.id }), 201).asset;
      const url = '/api/assets/' + a.id;
      assert.equal(a.filename, '湿地_100%.png');
      assert.deepEqual(a.tags, ['bird', '湿地']);
      assert.deepEqual([a.width, a.height, a.size, a.ownerUserId], [1, 1, png.length, 'alice']);
      assert.deepEqual((await req('GET', a.url)).rawPayload, png);
      if (driver === 'jsonl')
        assert.equal((await new JsonlAssetStore(path).read(a.id, 'alice')).filename, a.filename);
      for (const filters of ['tag=BIRD&q=ir&folderId=' + folder.id, 'q=%25', 'q=_'])
        assert.equal(checked(await req('GET', '/api/assets?' + filters), 200).total, 1);
      assert.equal(checked(await req('GET', '/api/assets?folderId='), 200).total, 0);
      assert.equal(checked(await req('GET', '/api/assets', undefined, 'bob'), 200).total, 0);
      assert.equal(checked(await req('GET', '/api/assets/folders', undefined, 'bob'), 200).folders.length, 0);
      for (const [method, target, payload] of [
        ['GET', a.url],
        ['GET', a.url.replace('uploads-assets', 'UPLOADS-ASSETS')],
        ['PATCH', url, { filename: 'other' }],
        ['POST', url + '/trash'],
        ['DELETE', url],
        ['PATCH', fid, { name: 'other' }],
        ['DELETE', fid],
      ])
        checked(await req(method, target, payload, 'bob'), 404);
      checked(await upload({ folderId: folder.id }, png, 'image/png', 'bob'), 404);
      checked(await req('DELETE', url), 409);
      checked(await req('POST', url + '/trash'), 200);
      checked(await req('GET', a.url), 404);
      assert.equal(checked(await req('GET', '/api/assets'), 200).total, 0);
      assert.equal(checked(await req('GET', '/api/assets?trashed=true'), 200).assets[0].id, a.id);
      checked(await req('DELETE', fid), 409);
      checked(await req('POST', url + '/restore', undefined, 'bob'), 404);
      checked(await req('POST', url + '/restore'), 200);
      assert.deepEqual((await req('GET', a.url)).rawPayload, png);
      const changed = checked(
        await req('PATCH', url, { folderId: null, filename: '海报.png', tags: ['New', ' new '] }),
        200,
      ).asset;
      assert.deepEqual([changed.folderId, changed.filename, changed.tags], [null, '海报.png', ['new']]);
      assert.equal(checked(await req('GET', '/api/assets?q=%25'), 200).total, 0);
      assert.equal(checked(await req('GET', '/api/assets?q=_'), 200).total, 0);
      checked(await req('PATCH', fid, { name: '已整理' }), 200);
      checked(await req('DELETE', fid), 200);
      checked(await req('POST', url + '/trash'), 200);
      checked(await req('DELETE', url), 200);
      checked(await req('GET', a.url), 404);
      assert.equal(checked(await req('GET', '/api/assets?trashed=true'), 200).total, 0);
      await assert.rejects(readFile(join(FILES_DIR, a.url.slice('/api/files/'.length))), { code: 'ENOENT' });
    },
  );

test('projectId query filters the asset list (T6 regression)', async (t) => {
  const prior = config.auth.required;
  config.auth.required = true;
  t.after(() => {
    config.auth.required = prior;
  });
  const { req, upload } = await fixture(t);
  const mine = checked(await upload({ projectId: 'p_abc123' }), 201).asset;
  checked(await upload({ projectId: 'p_other999' }), 201);
  checked(await upload({}), 201);
  const filtered = checked(await req('GET', '/api/assets?projectId=p_abc123'), 200);
  assert.equal(filtered.total, 1);
  assert.equal(filtered.assets[0].id, mine.id);
  assert.equal(checked(await req('GET', '/api/assets?projectId=p_abc123&trashed=true'), 200).total, 0);
  assert.equal(checked(await req('GET', '/api/assets'), 200).total, 3);
  checked(await req('GET', '/api/assets?projectId=not-a-project'), 400);
});

test('invalid image, invalid folder and file size limit leave no new bytes', async (t) => {
  const { req, upload } = await fixture(t);
  const folderPath = join(FILES_DIR, 'uploads-assets');
  const contents = () =>
    readdir(folderPath).catch((e) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
  const before = await contents();
  checked(await upload({}, Buffer.from('plain text')), 415);
  checked(await upload({}, png, 'image/jpeg'), 415);
  checked(await upload({ tags: '[malformed' }), 400);
  checked(await upload({ folderId: 'missing' }), 404);
  checked(await upload({}, Buffer.alloc(32 * 1024 * 1024 + 1)), 413);
  assert.deepEqual(await contents(), before);
  assert.equal(checked(await req('GET', '/api/assets'), 200).total, 0);
});
test('JPEG dimensions, inclusive 32 MiB file limit and retry after an interrupted purge', async (t) => {
  const { upload, req, assetStore, path } = await fixture(t);
  const jpeg = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCLAGVxf//Z',
    'base64',
  );
  const photo = checked(await upload({}, jpeg, 'image/jpeg'), 201).asset;
  assert.deepEqual([photo.contentType, photo.width, photo.height], ['image/jpeg', 2, 3]);
  const max = Buffer.alloc(32 * 1024 * 1024);
  png.copy(max);
  const large = checked(await upload({}, max), 201).asset;
  assert.equal(large.size, max.length);
  await assetStore.trash(large.id, 'alice', true);
  await assert.rejects(
    assetStore.purge(large.id, 'alice', async () => {
      throw new Error('disk unavailable');
    }),
    /disk unavailable/,
  );
  const resumed = new JsonlAssetStore(path);
  await assert.rejects(resumed.trash(large.id, 'alice', false), { code: 'asset_not_found' });
  await resumed.purge(large.id, 'alice', () => rm(join(FILES_DIR, large.url.slice('/api/files/'.length))));
  await assert.rejects(new JsonlAssetStore(path).read(large.id, 'alice'), { code: 'asset_not_found' });
  checked(await req('POST', '/api/assets/' + photo.id + '/trash'), 200);
  checked(await req('DELETE', '/api/assets/' + photo.id), 200);
});
test('legacy build without asset store returns 503', async (t) => {
  const { req, upload } = await fixture(t, 'missing');
  for (const res of [
    await req('GET', '/api/assets'),
    await req('GET', '/api/assets/folders'),
    await upload(),
  ])
    assert.equal(checked(res, 503).error, 'asset_store_unavailable');
});

for (const Driver of [LocalStorageDriver, CosStorageDriver])
  test(`${Driver.name}: storage key, URL, local bytes and overwrite contract`, async (t) => {
    const key = 'contract/' + randomUUID() + '.png';
    const calls = [];
    if (Driver === CosStorageDriver) {
      const prior = { ...config.cos };
      Object.assign(config.cos, {
        bucket: 'fixture',
        region: 'test',
        secretId: 'test',
        secretKey: 'test',
        prefix: 'contract/',
      });
      t.after(() => Object.assign(config.cos, prior));
      t.mock.method(globalThis, 'fetch', async (url, opts) => {
        calls.push({ url, opts });
        return new Response(null, { status: 200 });
      });
    }
    const d = new Driver();
    t.after(() => rm(d.localPath(key), { force: true }));
    assert.equal(d.exists(key), false);
    assert.equal(d.url(key), '/api/files/' + key);
    for (const bytes of [png, Buffer.from('replacement')]) {
      await d.put(key, bytes, 'image/png');
      assert.equal(d.exists(key), true);
      assert.deepEqual(await readFile(d.localPath(key)), bytes);
      if (Driver === CosStorageDriver) {
        assert.deepEqual(Buffer.from(calls.at(-1).opts.body), bytes);
        assert.equal(calls.at(-1).opts.method, 'PUT');
        assert.match(calls.at(-1).opts.headers.authorization, /q-sign-algorithm=/);
      }
    }
  });
