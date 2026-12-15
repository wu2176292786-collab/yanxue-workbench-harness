/** 预热实例：空凭据文件返回 null 而不是抛错，认领写入后按次读到新凭据。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveTenantToken } from '../src/host/index.ts'

test('预热实例：空凭据文件返回 null 而不是抛错，认领写入后按次读到新凭据', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-ctx-prewarm-'))
  try {
    const file = join(dir, 'token')
    writeFileSync(file, '', { mode: 0o400 })
    const env = { YX_TENANT_ID: '__prewarm__', YX_TENANT_TOKEN_FILE: file }
    assert.equal(resolveTenantToken(env), null)
    // 认领写入：原子替换后下一次读取拿到新凭据
    const jwt = 'aaa.bbb.ccc'
    const tmp = join(dir, '.token.tmp')
    writeFileSync(tmp, jwt, { mode: 0o400 })
    renameSync(tmp, file)
    assert.equal(resolveTenantToken(env), jwt)
    // 文件缺失在预热时也按 null 处理
    assert.equal(resolveTenantToken({ YX_TENANT_ID: '__prewarm__', YX_TENANT_TOKEN_FILE: join(dir, 'missing') }), null)
    // 非预热的租户实例缺失凭据仍然抛错
    assert.throws(() => resolveTenantToken({ YX_TENANT_ID: 't_real', YX_TENANT_TOKEN_FILE: join(dir, 'missing') }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
