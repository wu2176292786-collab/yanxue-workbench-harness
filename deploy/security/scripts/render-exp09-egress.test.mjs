import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderPilot } from './render-exp09-egress.mjs'

test('试点双向拒绝规则先于现有共享服务放行，地址缺失或重用时拒绝生成', () => {
  const sample = {
    bridge: 'br-123456789abc',
    target: '192.0.2.1',
    pilot: '192.0.2.2',
    gateway: '192.0.2.3',
    spawner: '192.0.2.4',
    study: '192.0.2.5',
    search: '192.0.2.6',
    browser: '192.0.2.7',
  }
  const rules = renderPilot(sample)
  const broad = rules.indexOf('ip daddr $STUDY_IP accept')
  for (const address of [sample.target, sample.pilot])
    for (const field of ['saddr', 'daddr']) {
      const drop = rules.indexOf('ip ' + field + ' ' + address + ' drop')
      assert.ok(drop > 0 && drop < broad)
    }
  assert.match(rules, /saddr 192\.0\.2\.1 ip daddr 192\.0\.2\.2 tcp dport 8896 accept/)
  assert.doesNotMatch(rules, /__[A-Z_]+__/)
  for (const target of [undefined, sample.study, sample.pilot, '0.0.0.0/0'])
    assert.throws(() => renderPilot({ ...sample, target }))
})
