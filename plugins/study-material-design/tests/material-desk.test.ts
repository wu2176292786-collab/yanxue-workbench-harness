import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NAV, navActive, navTarget } from '../src/client/nav.ts'

test('物料设计台在 Agent 和 PPT 之间，单独高亮，依赖原图像插件', () => {
  const i = NAV.findIndex(item => item.id === 'study-material-studio')
  assert.deepEqual(NAV.slice(i - 1, i + 2).map(item => item.id), [null, 'study-material-studio', 'study-deck'])
  const desk = NAV[i]!
  assert.equal(desk.label, '物料设计台')
  assert.equal('requires' in desk && desk.requires, 'dsh-image-gen')
  assert.equal(navTarget(desk, [{ name: 'dsh-image-gen' }]), 'study-material-studio')
  assert.deepEqual(NAV.filter(item => navActive(item, desk.id, [])).map(item => item.label), ['物料设计台'])
  assert.equal(navActive(desk, null, []), false)
  assert.equal(navActive(desk, 'study-deck', []), false)
})
