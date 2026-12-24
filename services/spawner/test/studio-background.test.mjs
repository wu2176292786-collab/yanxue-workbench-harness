import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { loadConfig } from '../src/config.ts';
import { createApp } from '../src/http/app.ts';
import { InstanceManager } from '../src/instances/manager.ts';
import { verifyTenantToken } from '../src/tenant-token.ts';

function config(base) {
  return loadConfig({
    YX_DATABASE_URL: 'postgres://127.0.0.1/test',
    YX_PUBLIC_BASE_URL: 'http://127.0.0.1:1',
    YX_SESSION_SECRET: 'm'.repeat(48),
    YX_TENANT_TOKEN_SECRET: 'n'.repeat(48),
    YX_COOKIE_SECURE: 'false',
    YX_GATEWAY_MODE: 'mock',
    YX_INSTANCE_ENDPOINT_MODE: 'published',
    YX_PLATFORM_CONFIG_TOKEN: 'p'.repeat(48),
    YX_STUDIO_BACKGROUND: 'on',
    YX_INSTANCE_STUDY_API_BASE: base,
    YX_PHOTO_DECK_UPSTREAM: base,
  });
}
async function serve(server, t) {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise((ok) => server.close(ok)));
  return 'http://127.0.0.1:' + server.address().port;
}
test('internal instance quote is authenticated, uncached and limited to current image prices', async (t) => {
  const cfg = config();
  let price = 6;
  const app = createApp({
    config: cfg,
    pool: {},
    auth: {},
    platform: {},
    logger: () => {},
    credits: {
      async userPricing() {
        return { imageModels: [{ model: 'local', creditsPerImage: price }], textModels: ['excluded'] };
      },
    },
  });
  const endpoint = (await serve(app.server, t)) + '/internal/instance-pricing';
  assert.equal((await fetch(endpoint)).status, 404);
  for (price of [6, 7]) {
    const res = await fetch(endpoint, { headers: { authorization: 'Bearer ' + cfg.platform.token } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await res.json(), { imageModels: [{ model: 'local', creditsPerImage: price }] });
  }
});
test('idle sweep and rolling refresh defer to active tenant jobs without a browser socket', async (t) => {
  let active = '/api/studio/background/pending';
  let hits = 0;
  const server = createServer((req, res) => {
    assert.ok(['/api/studio/background/pending','/api/studio/press/pending','/api/jobs/pending'].includes(req.url));
    const claims = verifyTenantToken(req.headers.authorization.slice(7), cfg.instances);
    assert.equal(claims.sub, row.tenant_id);
    assert.equal(claims.inst, row.id);
    hits++;
    if (active === 'invalid' && req.url === '/api/jobs/pending') return res.end('{}');
    if (active === 'failed' && req.url === '/api/studio/press/pending') res.statusCode = 503;
    res.end(JSON.stringify({ active: active === req.url }));
  });
  const cfg = config(await serve(server, t));
  const row = {
    status: 'ready',
    id: 'inst_test',
    tenant_id: 't_aaaaaaaaaaaaaaaa',
    user_id: 'u1',
    container_id: 'c1',
    created_at: new Date(0),
  };
  const repo = { listByStatuses: async () => [row], findById: async () => row, findLiveByUser: async () => row };
  const manager = new InstanceManager({ config: cfg, repo, pool: { query: async () => ({rows:[{value:'99'}]}) },
    runtime:{readFile:async()=> '98'},logger: () => {} });
  assert.equal(await manager.sweepIdle(), 0);
  assert.equal((await manager.refreshLiveInstances()).deferred, 1);
  assert.equal(hits, 6);
  for (active of ['/api/studio/press/pending','/api/jobs/pending','invalid','failed']) {
    assert.equal(await manager.sweepIdle(), 0);
    assert.equal((await manager.refreshLiveInstances()).deferred, 1);
  }
  active = '';
  assert.equal(await manager.tasksBusy(row), false);
});
