import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  composeProfilePatch,
  extractUserLayer,
  PROFILE_TEMPLATE_HEADER,
  USER_LAYER_MARKER,
} from './user-layer.mjs'

const IMAGE_BASE = `${PROFILE_TEMPLATE_HEADER}
# a top-level YAML array of loader patch entries
- id: web
  name: "@deepseek-ai/dsh-web"
  config:
    searchProvider: deepseek-search-api
    fetchProvider: deepseek-fetch-api
- id: web-fetch-http
  disabled: true
`

test('首次启动：没有旧文件时用户层为空', () => {
  assert.deepEqual(extractUserLayer('', IMAGE_BASE), { userLayer: '', reason: 'empty' })
  assert.deepEqual(extractUserLayer(undefined, IMAGE_BASE), { userLayer: '', reason: 'empty' })
})

test('只有当前镜像默认值时用户层为空', () => {
  assert.deepEqual(extractUserLayer(IMAGE_BASE, IMAGE_BASE), { userLayer: '', reason: 'base-prefix' })
})

test('用户层按标记提取', () => {
  const saved = composeProfilePatch(IMAGE_BASE, '- id: ui-theme\n  config:\n    preference: dark')
  assert.deepEqual(extractUserLayer(saved, IMAGE_BASE), {
    userLayer: '- id: ui-theme\n  config:\n    preference: dark',
    reason: 'marker',
  })
})

test('多个标记只取最后一个之后的内容', () => {
  const saved = `${IMAGE_BASE}\n\n${USER_LAYER_MARKER}\n- id: a\n\n${USER_LAYER_MARKER}\n- id: b\n`
  assert.deepEqual(extractUserLayer(saved, IMAGE_BASE), { userLayer: '- id: b', reason: 'marker' })
})

test('历史损坏：当前默认值后面又跟了一整份旧文件，整段丢弃', () => {
  const oldImage = `${PROFILE_TEMPLATE_HEADER}
- id: web
  config:
    fetchProvider: http
`
  const saved = `${IMAGE_BASE.trimEnd()}\n\n${oldImage}\n\n${oldImage}`
  assert.deepEqual(extractUserLayer(saved, IMAGE_BASE), { userLayer: '', reason: 'legacy-duplicated' })
})

test('历史损坏：旧文件被原地改过、无法归属时丢弃', () => {
  const oldImage = `${PROFILE_TEMPLATE_HEADER}
- id: ui-theme
  config:
    preference: dark
`
  assert.deepEqual(extractUserLayer(oldImage, IMAGE_BASE), { userLayer: '', reason: 'legacy-unknown' })
})

test('无标记但确实是接在默认值之后的用户条目，按前缀保留', () => {
  const saved = `${IMAGE_BASE.trimEnd()}\n- id: ui-theme\n  config:\n    preference: dark\n`
  assert.deepEqual(extractUserLayer(saved, IMAGE_BASE), {
    userLayer: '- id: ui-theme\n  config:\n    preference: dark',
    reason: 'base-prefix',
  })
})

test('写回最多只有一个标记，空用户层不写标记', () => {
  const once = composeProfilePatch(IMAGE_BASE, '- id: a\n')
  assert.equal(once.split(USER_LAYER_MARKER).length, 2)
  assert.equal(composeProfilePatch(IMAGE_BASE, '  \n'), `${IMAGE_BASE.trimEnd()}\n`)
})

test('反复 compose/extract 不累积默认值', () => {
  let saved = IMAGE_BASE
  for (let i = 0; i < 5; i++) {
    const { userLayer } = extractUserLayer(saved, IMAGE_BASE)
    saved = composeProfilePatch(IMAGE_BASE, userLayer)
  }
  assert.equal(saved, `${IMAGE_BASE.trimEnd()}\n`)
  assert.equal(saved.split(PROFILE_TEMPLATE_HEADER).length, 2)
})
