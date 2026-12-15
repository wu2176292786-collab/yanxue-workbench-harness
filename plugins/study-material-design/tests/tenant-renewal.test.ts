import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveTenantToken } from '../src/tenant-headers.ts'
import { StudyApi } from '../src/study-api.ts'

test('同一物料客户端读取续签后的凭据，上传和文件流也按次读取，文件失效时不发送请求', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-material-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'token')
  const env = { YX_TENANT_TOKEN_FILE: file, YX_TENANT_TOKEN: 'obsolete', YX_TENANT_ID: 't_offline' }
  const set = (value: string) => {
    writeFileSync(file + '.new', value, { mode: 0o400 })
    renameSync(file + '.new', file)
  }
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('authorization') ?? '')
    return Response.json({ materials: [] })
  })
  const api = new StudyApi({ baseUrl: 'https://offline.invalid', tenantToken: () => resolveTenantToken(env) })
  set('fixture.first.signature')
  await api.materials()
  set('fixture.second.signature')
  await api.uploadAsset({ filename: 'fixture.png', contentType: 'image/png', data: Buffer.from('test') })
  set('fixture.third.signature')
  await api.file('/api/files/item')
  assert.deepEqual(sent, ['Bearer fixture.first.signature', 'Bearer fixture.second.signature', 'Bearer fixture.third.signature'])
  for (const invalid of ['', 'truncated']) {
    set(invalid)
    await assert.rejects(api.file('/api/files/item'))
  }
  rmSync(file)
  await assert.rejects(api.file('/api/files/item'))
  assert.equal(sent.length, 3)
})
