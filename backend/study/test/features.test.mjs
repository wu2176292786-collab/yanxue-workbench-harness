import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFeatureFlags, isFeatureEnabled, FEATURE_FLAGS } from '../src/features.ts';

test('未配置时所有开关默认关闭，未知 flag 一律 false', () => {
  const config = parseFeatureFlags(undefined);
  for (const key of Object.keys(FEATURE_FLAGS)) {
    assert.equal(isFeatureEnabled(config, key, 't_1'), false);
  }
  assert.equal(isFeatureEnabled(config, 'not_a_flag', 't_1'), false);
});

test('全局默认开启，未列入名单的租户同样生效', () => {
  const config = parseFeatureFlags(JSON.stringify({ default: { asyncExport: true } }));
  assert.equal(isFeatureEnabled(config, 'asyncExport', 't_1'), true);
  assert.equal(isFeatureEnabled(config, 'asyncExport', null), true);
  assert.equal(isFeatureEnabled(config, 'exportAudit', 't_1'), false);
});

test('租户显式配置覆盖全局默认（灰度与回滚）', () => {
  const config = parseFeatureFlags(JSON.stringify({
    default: { asyncExport: true },
    tenants: { 't_pilot': { asyncExport: false } },
  }));
  assert.equal(isFeatureEnabled(config, 'asyncExport', 't_pilot'), false);
  assert.equal(isFeatureEnabled(config, 'asyncExport', 't_other'), true);
  assert.equal(isFeatureEnabled(config, 'asyncExport', null), true);
});

test('显式关闭优先于全局开启；显式开启可覆盖全局关闭', () => {
  const config = parseFeatureFlags(JSON.stringify({
    default: { exportAudit: false },
    tenants: { 't_on': { exportAudit: true } },
  }));
  assert.equal(isFeatureEnabled(config, 'exportAudit', 't_on'), true);
  assert.equal(isFeatureEnabled(config, 'exportAudit', 't_off'), false);
});

test('非法 JSON 与非法结构回退到全关，不抛错', () => {
  const broken = parseFeatureFlags('not-json');
  assert.equal(isFeatureEnabled(broken, 'asyncExport', 't_1'), false);
  const shape = parseFeatureFlags(JSON.stringify({ default: 'yes', tenants: 42 }));
  assert.equal(isFeatureEnabled(shape, 'asyncExport', 't_1'), false);
});

test('名单外的布尔字段不被采纳', () => {
  const config = parseFeatureFlags(JSON.stringify({ default: { asyncExport: 'yes', unknownFlag: true } }));
  assert.equal(isFeatureEnabled(config, 'asyncExport', 't_1'), false);
  assert.equal(isFeatureEnabled(config, 'unknownFlag', 't_1'), false);
});
