/**
 * 图像工作台第一期：文字模型没有配置时的行为。
 *
 * 单独一个文件，因为 config.ts 在 import 时读取环境变量——这里不能像其他用例那样
 * 先把 ENHANCE_API_KEY 设上。期望是如实退回固定模板并说明原因，而不是报错或静默。
 */
process.env.TENANT_AUTH_MODE = 'off';
process.env.AUTH_REQUIRED = 'false';
delete process.env.ENHANCE_API_KEY;
delete process.env.STUDIO_LLM_API_KEY;

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-visual-nokey-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlVisualStore } = await import('../src/visual/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

test('文字模型没配置：画面方案和视觉规范都退回并说明原因，不调任何模型', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-visual-nokey-app-'));
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    visualStore: new JsonlVisualStore(join(dir, 'visual.jsonl')),
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '湿地观鸟研学营' } });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().project.projectId;

  const plan = await app.inject({
    method: 'POST',
    url: `/api/projects/${id}/visual/scene-plan`,
    payload: { brief: { materialId: 'banner', name: '研学条幅', ratio: '50 : 7', directive: '设计一张条幅', craft: null, drawn: [], reserved: [] }, values: {} },
  });
  assert.equal(plan.statusCode, 200, plan.body);
  assert.equal(plan.json().plan, null);
  assert.equal(plan.json().fallback, true);
  assert.match(plan.json().reason, /文字模型还没有配置/);

  const spec = await app.inject({ method: 'POST', url: `/api/projects/${id}/visual/spec/generate` });
  assert.equal(spec.statusCode, 200, spec.body);
  assert.equal(spec.json().spec, null);
  assert.equal(spec.json().fallback, true);
  assert.match(spec.json().reason, /文字模型还没有配置/);

  await app.close();
});
