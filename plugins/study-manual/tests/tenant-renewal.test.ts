import assert from 'node:assert/strict'
import { generateKeyPairSync, hash, verify } from 'node:crypto'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { captions, storedSource } from '../src/stored-source.ts'

test('手册渲染、签名发布和下载核对分别使用当时的文件凭据', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-manual-renew-'))
  const file = join(dir, 'tenant'), key = join(dir, 'fixture.pem')
  const env = process.env
  process.env = { ...env, YX_TENANT_TOKEN_FILE: file, YX_HANDBOOK_PRIVATE_KEY_FILE: key }
  t.after(() => { process.env = env; rmSync(dir, { recursive: true, force: true }) })
  delete process.env.YX_TENANT_TOKEN
  const rotate = (value: string) => {
    writeFileSync(file + '.new', value + '\n', { mode: 0o400 })
    renameSync(file + '.new', file)
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  const bytes = Buffer.from('fixture')
  const keys = Object.keys(captions.student)
  const args = { projectId: 'p_fixture', audience: 'student', expectedRevision: 1, handbookVersion: 1 } as const
  const calls: string[] = []
  const fetchImpl: typeof fetch = async (url, options) => {
    const headers = new Headers(options?.headers)
    assert.equal(headers.get('x-yx-actor'), 'agent')
    const auth = headers.get('authorization')!
    calls.push(auth)
    if (String(url).endsWith('/render')) return Response.json({ ...args, revision: 1, version: 1, ready: true, keys,
      chapters: Object.fromEntries(keys.map(k => [k, { content: k, stale: false }])) })
    if (options?.method === 'POST') {
      const name = 'p_fixture-student-' + String(url).split('/').slice(-2).join('-')
      const message = Buffer.from('yx-book-v1:' + hash('sha256', auth) + ':' + name)
      assert.ok(verify(null, message, publicKey, Buffer.from(headers.get('x-yx-handbook-signature')!, 'base64url')))
      rotate('fixture.download.signature')
      return Response.json({ stored: true })
    }
    return new Response(bytes)
  }
  rotate('fixture.render.signature')
  const source = await storedSource(args, { fetchImpl })
  rotate('fixture.publish.signature')
  await source.publish(bytes, 'pptx')
  assert.deepEqual(calls, ['Bearer fixture.render.signature', 'Bearer fixture.publish.signature', 'Bearer fixture.download.signature'])
  process.env.YX_TENANT_TOKEN = 'local-inline'
  rmSync(file)
  await assert.rejects(source.publish(bytes, 'pdf'), /凭据/)
  rotate(' ')
  await assert.rejects(storedSource(args, { fetchImpl }), /凭据/)
  assert.equal(calls.length, 3)
  delete process.env.YX_TENANT_TOKEN_FILE
  await storedSource(args, { fetchImpl })
  assert.equal(calls.at(-1), 'Bearer local-inline')
})
