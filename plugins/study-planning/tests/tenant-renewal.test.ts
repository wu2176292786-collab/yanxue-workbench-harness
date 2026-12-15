import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveTenantToken } from '../src/host/index.ts'


test('预热实例：空凭据文件返回 null 而不是抛错，认领写入后按次读到新凭据', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-prewarm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'token')
  writeFileSync(file, '')
  const env = { YX_TENANT_TOKEN_FILE: file, YX_TENANT_ID: '__prewarm__' } as NodeJS.ProcessEnv
  assert.equal(resolveTenantToken(env), null)
  rmSync(file)
  assert.equal(resolveTenantToken(env), null)
  writeFileSync(file + '.new', 'adopted.jwt.signature', { mode: 0o400 })
  renameSync(file + '.new', file)
  assert.equal(resolveTenantToken(env), 'adopted.jwt.signature')
  const tenantEnv = { YX_TENANT_TOKEN_FILE: file, YX_TENANT_ID: 't_real' } as NodeJS.ProcessEnv
  writeFileSync(file + '.new', '')
  renameSync(file + '.new', file)
  assert.throws(() => resolveTenantToken(tenantEnv))
})
