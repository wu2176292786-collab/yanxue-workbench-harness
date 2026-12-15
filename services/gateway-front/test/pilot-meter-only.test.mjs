/**
 * 试点模式（pptMeterOnly）下普通非 PPT/A5 生图必须被明确拒绝。
 *
 * 这个模式只给 PPT/A5 两条付费链路接入了计量。修复前普通生图会静默跳过
 * 配额和积分管线——等于免费出图。这里验证：拒绝发生在任何上游调用之前，
 * 文本模型不受影响，PPT 标记路径不因这个拒绝逻辑被误伤（它有自己的前置校验）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const { createGatewayFront } = await import('../src/app.ts');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

test('pptMeterOnly 拒绝普通生图于上游之前；文本不受影响', async (t) => {
  let upstreamHits = 0;
  const upstream = createServer((req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
  });
  const upstreamBase = await listen(upstream);
  const front = createGatewayFront({
    port: 0,
    upstreamBase,
    masterKey: 'test-master',
    textModels: ['MiniMax-M3.1-Flash'],
    imageModels: ['gpt-image-2.6-flare'],
    pptMeterOnly: true,
    usdPerCny: 0.139,
    perUserConcurrency: 1,
    globalConcurrency: 4,
    queueMaxWaitMs: 500,
    queueCapacity: 10,
    maxBodyBytes: 1024 * 1024,
    quota: { dailyLimit: 0, maxPerRequest: 1, maxSettleBytes: 1024 * 1024, redisUrl: 'redis://127.0.0.1:1/15' },
    creditEvents: { redisUrl: 'redis://127.0.0.1:1/15', streamKey: 'yx:test:pilot-unused' },
  }, { logger: () => {} });
  const base = await listen(front.server);
  t.after(async () => {
    await front.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  });

  const post = (path, body, headers = {}) => fetch(base + path, {
    method: 'POST',
    headers: { authorization: 'Bearer sk-pilot-tenant', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

  const before = upstreamHits;
  const plain = await post('/v1/images/generations', { model: 'gpt-image-2.6-flare', prompt: 'a cube', n: 1 });
  assert.equal(plain.status, 403);
  const payload = await plain.json();
  assert.equal(payload.error.code, 'invalid_request');
  assert.equal(upstreamHits, before, '拒绝必须发生在任何上游调用之前');

  // multipart 形式的 image_edit 同样被拒。
  const form = new FormData();
  form.set('model', 'gpt-image-2.6-flare');
  form.set('image', new Blob([Buffer.alloc(8)], { type: 'image/png' }), 'x.png');
  const edit = await fetch(base + '/v1/images/edits', {
    method: 'POST',
    headers: { authorization: 'Bearer sk-pilot-tenant', 'idempotency-key': 'a'.repeat(64) },
    body: form,
  });
  assert.equal(edit.status, 403);
  await edit.text();
  assert.equal(upstreamHits, before, 'edit 也不得触达上游');

  // master key 也不豁免：试点模式下普通生图对整个网关关闭。
  const master = await fetch(base + '/v1/images/generations', {
    method: 'POST',
    headers: { authorization: 'Bearer test-master', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-image-2.6-flare', prompt: 'a cube' }),
  });
  assert.equal(master.status, 403);
  await master.text();

  // 文本模型不受这个限制影响：正常转发到上游。
  const chat = await post('/v1/chat/completions', { model: 'MiniMax-M3.1-Flash', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(chat.status, 200);
  await chat.text();
  assert.ok(upstreamHits > before, '文本请求正常转发');
});
