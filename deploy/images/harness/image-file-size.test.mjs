import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileSizeReceipt } from './image-file-size.mjs'

test('PNG 保存回执保留请求记录并纠正输出尺寸', () => {
  const data = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(data)
  data.writeUInt32BE(1536, 16)
  data.writeUInt32BE(559, 20)
  const receipt = fileSizeReceipt({ data, mediaType: 'image/png' }, '1536x192, quality=high')
  assert.equal(receipt.output, '1536x559, quality=high')
  assert.match(receipt.notice, /原回执尺寸 1536x192/)
})

test('SVG 优先使用根尺寸，只给出 viewBox 的文件明确标出坐标单位', () => {
  const probe = svg => fileSizeReceipt({ data: Buffer.from(svg), mediaType: 'image/svg+xml' }, 'svg').notice
  assert.match(probe('<svg width="800px" height="100" viewBox="0 0 16 2"/>'), /800x100 px/)
  assert.match(probe('<!-- <svg width="2" height="3"> --><svg viewBox="0 0 4040 505"/>'), /4040x505 viewBox/)
  assert.match(probe('<svg><image width="2" height="3"/></svg>'), /未能/)
})
