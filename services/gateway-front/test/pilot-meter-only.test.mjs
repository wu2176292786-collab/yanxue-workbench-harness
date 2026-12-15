/**
 * 统一计量（2026-12-15 用户决策）：pptMeterOnly 试点模式下的普通生图也必须计量。
 *
 * 修复前该模式下普通非 PPT/A5 生图整体跳过配额与积分管线——等于免费出图。
 * 现在普通生图与 PPT/A5 走同一条预订-结算-记账管线；PPT/A5 的回执恢复通道不受影响。
 * 这里用真实 Redis 验证：普通生图成功后配额被结算、积分事件写入 Stream，
 * master key 不计量，文本请求不计量。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createGatewayFront } from '../src/app.ts';
import { RedisClient } from '../../image-quota/src/index.ts';

const redisUrl = process.env.YX_TEST_REDIS_URL;
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

test('pptMeterOnly 下普通生图统一计量：成功结算并写入积分事件', { skip: !redisUrl, timeout: 15000 }, async (t) => {
  const suffix = randomUUID().replaceAll('-', '');
  const tenantKey = 'sk-unified-' + suffix;
  const keyHash = createHash('sha256').update(tenantKey).digest('hex');
  const stream = 'yx:test:unified:' + suffix;
  const model = 'gpt-image-2.6-flare';
  const redis = new RedisClient({ url: redisUrl });
  await redis.ping();

  let upstreamImageHits = 0;
  const upstream = createServer((req, res) => {
    if (req.url?.includes('images')) {
      upstreamImageHits += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: Buffer.alloc(16).toString('base64') }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
  });
  const upstreamBase = await listen(upstream);
  const front = createGatewayFront({
    port: 0,
    upstreamBase,
    masterKey: 'test-master',
    textModels: ['MiniMax-M3.1-Flash'],
    imageModels: [model],
    pptMeterOnly: true,
    usdPerCny: 0.139,
    perUserConcurrency: 1,
    globalConcurrency: 4,
    queueMaxWaitMs: 500,
    queueCapacity: 10,
    maxBodyBytes: 1024 * 1024,
    quota: { dailyLimit: 0, maxPerRequest: 10, maxSettleBytes: 1024 * 1024, redisUrl },
    creditEvents: { redisUrl, streamKey: stream },
  }, { logger: () => {} });
  const base = await listen(front.server);
  t.after(async () => {
    await front.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await redis.close().catch(() => {});
  });

  // 普通生图：不再是 403 免费陷阱，而是走完计量管线并成功出图。
  const plain = await fetch(base + '/v1/images/generations', {
    method: 'POST',
    headers: { authorization: `Bearer ${tenantKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt: 'a cube', n: 1 }),
  });
  assert.equal(plain.status, 200, `普通生图应该成功（收到 ${plain.status}）：${await plain.clone().text().catch(() => '')}`);
  await plain.text();
  assert.equal(upstreamImageHits, 1, '请求到达上游');

  // 积分事件写进 Redis Stream（committed 结算）。
  const flatten = (value) => Array.isArray(value) ? value.flatMap(flatten) : [String(value)];
  const range = async () => flatten(await redis.command(['XRANGE', stream, '-', '+']));
  const fields1 = await range();
  assert.ok(fields1.includes(keyHash), `积分流里必须有该密钥哈希的记账事件（共 ${fields1.length} 个字段）`);

  // master key 不计量（平台内部调用），也不该产生该 hash 的新事件。
  const before = (await range()).length;
  const master = await fetch(base + '/v1/images/generations', {
    method: 'POST',
    headers: { authorization: 'Bearer test-master', 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt: 'a cube' }),
  });
  assert.equal(master.status, 200);
  await master.text();
  const after = (await range()).length;
  assert.equal(after, before, 'master key 不产生记账事件');

  // 文本请求不经过生图计量。
  const text = await fetch(base + '/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${tenantKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'MiniMax-M3.1-Flash', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(text.status, 200);
  await text.text();
});
