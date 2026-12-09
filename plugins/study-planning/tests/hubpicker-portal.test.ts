import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/client/stages/HubPicker.tsx', import.meta.url), 'utf8')

test('供应商选择遮罩必须 portal 到 body，否则外壳顶栏穿透遮罩', () => {
  // 就地渲染的 fixed 遮罩会被外壳玻璃容器（backdrop-filter/container-type）
  // 的层叠上下文俘获：z-index 40 拼不过顶栏 z-index 30，顶栏在遮罩上方保持高亮。
  assert.match(src, /createPortal\(<div className="sp-hub-overlay"/)
  assert.match(src, /document\.body\)/)
})
