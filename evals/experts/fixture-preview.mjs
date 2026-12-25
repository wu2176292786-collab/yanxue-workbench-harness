// Offline history only. The repository reference stands in for an unaccepted preview.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const sharp = createRequire(new URL('../../study-mock/server/package.json', import.meta.url))('sharp')
const source = new URL('../../template-refs/poster/02.jpg', import.meta.url)

export async function seedPreview({ tenantId, assets, storage }, projectId, row) {
  assert.match(tenantId, /^t_[a-z0-9]+$/)
  assert.equal(storage.id, 'local')
  const bytes = readFileSync(source)
  const id = 'a_' + randomUUID()
  const now = new Date().toISOString()
  const { width, height } = await sharp(bytes).metadata()
  await storage.put(`tenants/${tenantId}/assets/${id}.jpg`, bytes, 'image/jpeg')
  await assets.create({
    id, projectId, tenantId, materialId: row.materialId, materialRowId: row.id,
    kind: 'upload', source: 'studio-candidate', filename: '合成测试预览.jpg',
    contentType: 'image/jpeg', width, height, size: bytes.length, tags: [],
    folderId: null, workspaceId: null, ownerUserId: null, trashedAt: null,
    createdAt: now, updatedAt: now,
  })
  return id
}

export async function readPreview(call, project, item, tenantId) {
  const { assets } = await call('GET', '/api/assets?projectId=' + project)
  assert.equal(assets.length, 1)
  const [asset] = assets
  assert.equal(asset.source, 'studio-candidate')
  assert.equal(asset.projectId, project)
  assert.equal(asset.materialRowId, item.rowId)
  assert.equal(asset.materialId, item.projectMaterialId)
  assert.equal(asset.id, item.run.background.candidateAssetId)
  assert.match(asset.id, /^a_[a-f0-9-]+$/)
  assert.equal(asset.url, `/api/files/tenants/${tenantId}/assets/${asset.id}.jpg`)
  assert.equal(asset.contentType, 'image/jpeg')
  const bytes = await call('GET', asset.url)
  assert.ok(bytes.equals(readFileSync(source)))
  const { info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
  assert.equal(info.width, asset.width)
  assert.equal(info.height, asset.height)
  return { type: asset.contentType, digest: createHash('sha256').update(bytes).digest('hex') }
}
