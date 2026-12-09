import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/client/parts.tsx', import.meta.url), 'utf8')

test('context-hub Modal/Drawer 遮罩必须 portal 到 body', () => {
  assert.match(src, /createPortal\(children, document\.body\)/)
  assert.match(src, /return layer\(<div className="cx-layer center"/)
  assert.match(src, /return layer\(<div className="cx-layer"/)
})
