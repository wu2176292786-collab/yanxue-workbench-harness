/**
 * GET /api/image-capabilities：图像工作台按当前模型过滤比例用的那份能力表。
 *
 * 与模板中心、实例入口同源（src/image-model-capabilities.json），公开可读、
 * 不含租户数据，所以不需要登录。
 */
process.env.AUTH_REQUIRED = 'true';
process.env.AUTH_DEV_MODE = 'true';

import './suite-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { buildApp } = await import('../src/app.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const here = dirname(fileURLToPath(import.meta.url));
const shared = JSON.parse(readFileSync(join(here, '..', 'src', 'image-model-capabilities.json'), 'utf8'));

test('未登录也能读；内容就是能力表本身，通道比例是 11 个（没有 7:1）', async () => {
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const res = await app.inject({ method: 'GET', url: '/api/image-capabilities' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.version, shared.version);
  assert.deepEqual(body.models, shared.models);
  assert.deepEqual(body.unknownModel, shared.unknownModel);
  assert.deepEqual(body.aspects.map((a) => a.label), ['1:1', '3:2', '7:5', '4:3', '3:4', '2:3', '16:9', '9:16', '2:1', '3:1', '4:9']);
  assert.equal(body.aspects.find((a) => a.label === '3:1').size, '3072x1024');
  assert.equal(res.headers['cache-control'], 'public, max-age=300');
  // 不含任何密钥 / 租户数据：整份响应里只有比例、尺寸和模型说明。
  assert.ok(!/sk-|Bearer|token/i.test(res.body));
  await app.close();
});
