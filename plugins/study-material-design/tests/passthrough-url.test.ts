import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rewriteAssetUrls, rewriteFileUrl } from '../src/passthrough-url.ts'

test('rewriteFileUrl: /api/files 加代理前缀，已重写与原样的其他路径不动（T5 回归）', () => {
  assert.equal(rewriteFileUrl('/api/files/tenants/t1/assets/a_1.png'), '/study/files/api/files/tenants/t1/assets/a_1.png')
  assert.equal(rewriteFileUrl('/study/files/api/files/x.png'), '/study/files/api/files/x.png')
  assert.equal(rewriteFileUrl('/api/assets/a_1'), '/api/assets/a_1')
  assert.equal(rewriteFileUrl('/study-manual/files/x/y.pdf'), '/study-manual/files/x/y.pdf')
})

test('rewriteAssetUrls: 深遍历只改 url 字段，嵌套结构与非文件路径不受影响', () => {
  const input = {
    assets: [
      { id: 'a_1', url: '/api/files/tenants/t/assets/a_1.png', filename: '海报.png' },
      { id: 'a_2', url: '/study/files/api/files/tenants/t/assets/a_2.png' },
    ],
    nested: { hero: { url: '/api/files/uploads-assets/a_3.png' } },
    total: 2,
    note: 'url 这个字出现在普通字符串里不动',
  }
  const out = rewriteAssetUrls(input) as any
  assert.equal(out.assets[0].url, '/study/files/api/files/tenants/t/assets/a_1.png')
  assert.equal(out.assets[1].url, '/study/files/api/files/tenants/t/assets/a_2.png')
  assert.equal(out.nested.hero.url, '/study/files/api/files/uploads-assets/a_3.png')
  assert.equal(out.total, 2)
  assert.equal(out.note, input.note)
  assert.equal(rewriteAssetUrls('plain'), 'plain')
  assert.equal(rewriteAssetUrls(null), null)
})
