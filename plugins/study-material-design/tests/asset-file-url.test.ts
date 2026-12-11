import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveManualFileUrl } from '../src/asset-file.ts'

test('无效链接提示两个文件生成工具并保留收到的原值', () => {
  const received = ' https://example.invalid/带 空格%20.pdf '
  assert.throws(() => resolveManualFileUrl(received), (error: Error) =>
    error.message.includes('study_generate_manual 或 study_generate_document') && error.message.endsWith(received))
})
