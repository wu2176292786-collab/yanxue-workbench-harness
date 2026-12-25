import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { InstanceProxy } from '../src/proxy/instance-proxy.ts';

const path = '/plugins/??dsh-study-radar,dsh-other';
const assets = process.env.YX_TEST_RADAR_UPGRADE_DIR;
const read = name => readFileSync(join(assets, name + '.txt'), 'utf8').trimEnd();

async function serve(t, body, radarUpgradeDir) {
  async function listen(handler) {
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return server.address().port;
  }
  const requests = [];
  const port = await listen((req, res) => {
    requests.push(req.headers);
    res.setHeader('set-cookie', 'private=instance');
    res.setHeader('content-security-policy', "default-src 'self'");
    res.setHeader('cache-control', 'public, immutable');
    res.setHeader('etag', '"upstream"');
    res.setHeader('content-type', 'application/javascript');
    if (req.headers.cookie === 'page=expired') res.writeHead(401).end();
    else if (req.headers['if-none-match'] === '"upstream"') res.writeHead(304).end();
    else res.end(body());
  });
  const session = pageCookie => ({ endpoint: { host: '127.0.0.1', port }, publicAuthority: 'demo.local', pageCookie });
  const proxy = new InstanceProxy({
    config: { cookieName: 'login' },
    auth: { currentUser: async userId => ({ userId, tenantId: 'tenant' }) },
    repo: { findByHost: async () => ({ id: 'demo', user_id: 'alice', tenant_id: 'tenant', status: 'ready' }) },
    manager: {
      touch() {}, beginConnection() {}, endConnection() {},
      getRuntimeSession: () => session(requests.length ? 'page=current' : 'page=expired'),
      refreshSession: async () => session('page=current'),
    },
    radarUpgradeDir,
    logger() {},
  });
  const proxyPort = await listen((req, res) => proxy.handleHttp(req, res));
  function get(headers = {}, url = path) {
    return new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port: proxyPort, path: url,
        headers: { host: 'demo.local', cookie: 'login=alice', 'x-yx-browser-proof': 'forged', ...headers },
      }, async res => {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
      }).on('error', reject).end();
    });
  }
  return { get, requests };
}

test('missing radar asset leaves plugin bytes and validators untouched, even after session refresh', async t => {
  const { get, requests } = await serve(t, () => 'unchanged', 'no-such-directory');
  assert.equal((await get({ cookie: 'login=bob' })).status, 403);
  assert.equal((await get({ origin: 'https://other.local' })).status, 403);
  assert.equal(requests.length, 0);
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.body, 'unchanged');
  assert.equal(response.headers.etag, '"upstream"');
  assert.equal(response.headers['set-cookie'], undefined);
  assert.deepEqual(requests.map(h => h.cookie), ['page=expired', 'page=current']);
  assert.ok(requests.every(h => !h['x-yx-browser-proof']));
  assert.equal((await get({ 'if-none-match': '"upstream"' })).status, 304);
});

test('verified radar releases upgrade only known modules and always recheck the current instance',
  { skip: assets ? false : 'set YX_TEST_RADAR_UPGRADE_DIR to the deployment assets' }, async t => {
    let content;
    const { get, requests } = await serve(t, () => content, assets);
    const current = read('new');
    const dir = mkdtempSync(join(tmpdir(), 'radar-assets-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'new.txt'), current + '\n// changed');
    content = read('old');
    const tampered = await serve(t, () => content, dir);
    assert.ok((await tampered.get()).body === content);
    for (const name of ['old', 'mid', 'b72', 'c73', 'd74', 'e75', 'learning']) {
      content = 'before;' + read(name) + ';after';
      const response = await get({ 'if-none-match': '"upstream"' });
      assert.equal(response.status, 200);
      assert.ok(response.body === 'before;' + current + ';after', name);
      assert.equal(response.headers['set-cookie'], undefined);
      assert.equal(response.headers['content-security-policy'], "default-src 'self'");
      assert.equal(Number(response.headers['content-length']), Buffer.byteLength(response.body));
      assert.equal(response.headers['cache-control'], 'private, no-cache');
      assert.notEqual(response.headers.etag, '"upstream"');
      assert.equal((await get({ 'if-none-match': response.headers.etag })).status, 304);
    }
    assert.ok(requests.every(h => !h['x-yx-browser-proof']));
    const calls = requests.length;
    assert.equal((await get({ cookie: 'login=bob' })).status, 403);
    assert.equal(requests.length, calls);
    content = read('old').replace('factory:', 'factory :');
    assert.ok((await get()).body === content);
    content = current;
    assert.ok((await get()).body === content);
    content = read('old');
    assert.ok((await get({}, '/plugins/?other')).body === content);
  });
