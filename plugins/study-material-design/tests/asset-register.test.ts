/**
 * P0-3 插件侧回归：生成物字节校验 + 素材登记/物料完成的后端调用契约。
 * 不触网：本地 http 服务只记录请求并按约定返回。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readGeneratedFile, resolveManualFileUrl, DOCX_MIME } from '../src/asset-file.ts'
import { StudyApi } from '../src/study-api.ts'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
  'base64',
)
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n')
const DOCX = Buffer.concat([Buffer.from('PK\u0003\u0004', 'latin1'), Buffer.alloc(32)])

async function withTempFiles(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'yx-plugin-assets-'))
  try { await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('readGeneratedFile: 按扩展名与字节双重校验 PNG/JPEG/PDF/DOCX', async () => {
  await withTempFiles(async (dir) => {
    const poster = join(dir, 'poster.png')
    await writeFile(poster, PNG)
    assert.deepEqual(readGeneratedFile(poster), { data: PNG, filename: 'poster.png', contentType: 'image/png' })

    const pdf = join(dir, '手册.pdf')
    await writeFile(pdf, PDF)
    assert.equal(readGeneratedFile(pdf).contentType, 'application/pdf')

    const docx = join(dir, '手册.docx')
    await writeFile(docx, DOCX)
    assert.equal(readGeneratedFile(docx).contentType, DOCX_MIME)

    const fake = join(dir, 'fake.pdf')
    await writeFile(fake, Buffer.from('not a pdf'))
    assert.throws(() => readGeneratedFile(fake), /内容与扩展名不一致/)

    const unsupported = join(dir, 'notes.txt')
    await writeFile(unsupported, 'hello')
    assert.throws(() => readGeneratedFile(unsupported), /只接收 PNG \/ JPEG/)

    assert.throws(() => readGeneratedFile('relative.png'), /必须是绝对路径/)
    assert.throws(() => readGeneratedFile(join(dir, 'missing.png')), /找不到这个文件/)
  })
})

test('resolveManualFileUrl: 把手册链接还原成本机文件，越界/不存在的链接报错', async () => {
  await withTempFiles(async (dir) => {
    const id = '20261205-120000-良渚手册'
    await mkdir(join(dir, id), { recursive: true })
    const pdf = join(dir, id, '研学手册.pdf')
    await writeFile(pdf, PDF)
    const prior = process.env.YX_MANUAL_OUTPUT_DIR
    process.env.YX_MANUAL_OUTPUT_DIR = dir
    try {
      const url = `/study-manual/files/${encodeURIComponent(id)}/${encodeURIComponent('研学手册.pdf')}`
      assert.equal(resolveManualFileUrl(url), pdf)
      assert.throws(() => resolveManualFileUrl(`/study-manual/files/${encodeURIComponent(id)}/${encodeURIComponent('../x.pdf')}`), /不合法|找不到/)
      assert.throws(() => resolveManualFileUrl('/study-manual/files/nope/x.pdf'), /找不到这份手册/)
      assert.throws(() => resolveManualFileUrl('/api/files/uploads-assets/a.pdf'), /必须是 study_generate_manual/)
    } finally {
      if (prior === undefined) delete process.env.YX_MANUAL_OUTPUT_DIR
      else process.env.YX_MANUAL_OUTPUT_DIR = prior
    }
  })
})

test('StudyApi: uploadAsset 发 multipart 并把 assetId 原样返回；completeMaterial 调完成端点', async () => {
  const requests: { method: string; url: string; contentType: string; body: Buffer; auth?: string }[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk as Buffer))
    req.on('end', () => {
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        contentType: String(req.headers['content-type'] ?? ''),
        body: Buffer.concat(chunks),
        ...(req.headers.authorization ? { auth: req.headers.authorization } : {}),
      })
      res.setHeader('content-type', 'application/json')
      if (req.url?.endsWith('/complete')) {
        res.end(JSON.stringify({ material: { id: 'pm_1', materialId: 'poster', quantity: 1, specs: {}, status: 'done', assetId: 'a_1' }, assetId: 'a_1' }))
      } else {
        res.end(JSON.stringify({ asset: { id: 'a_1', filename: 'poster.png', contentType: 'image/png', size: PNG.length, width: 1, height: 1, tags: [], url: '/api/files/uploads-assets/a_1.png', createdAt: 'now' } }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    const api = new StudyApi({ baseUrl: `http://127.0.0.1:${port}`, tenantToken: 'tenant-token' })
    const { asset } = await api.uploadAsset({
      data: PNG,
      filename: '海报.png',
      contentType: 'image/png',
      projectId: 'p_1',
      materialId: 'poster',
      materialRowId: 'pm_1',
      source: 'agent',
      tags: ['海报'],
    })
    assert.equal(asset.id, 'a_1')
    const upload = requests[0]!
    assert.equal(upload.method, 'POST')
    assert.equal(upload.url, '/api/assets/upload')
    assert.match(upload.contentType, /^multipart\/form-data; boundary=/)
    assert.equal(upload.auth, 'Bearer tenant-token')
    const body = upload.body.toString('utf8')
    assert.match(body, /name="projectId"\r\n\r\np_1/)
    assert.match(body, /name="materialRowId"\r\n\r\npm_1/)
    assert.match(body, /name="source"\r\n\r\nagent/)
    assert.match(body, /filename="海报.png"/)

    const done = await api.completeMaterial('p_1', 'pm_1', 'a_1')
    assert.equal(done.material.status, 'done')
    assert.equal(done.material.assetId, 'a_1')
    const complete = requests[1]!
    assert.equal(complete.method, 'POST')
    assert.equal(complete.url, '/api/projects/p_1/materials/pm_1/complete')
    assert.deepEqual(JSON.parse(complete.body.toString('utf8')), { assetId: 'a_1' })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('StudyApi: 后端失败时抛 StudyApiError，调用方据此禁止说“已归档”', async () => {
  const server = createServer((_req, res) => {
    res.statusCode = 413
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: 'file_too_large', message: '文件过大' }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    const api = new StudyApi({ baseUrl: `http://127.0.0.1:${port}` })
    await assert.rejects(
      api.uploadAsset({ data: PNG, filename: 'x.png', contentType: 'image/png' }),
      (error: any) => error.status === 413 && error.code === 'file_too_large',
    )
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('物料工具目录按实际尺寸提示超宽和超高物料的生成路径', async t => {
  const sizes = [[4000, 1000], [202, 25], [25, 202], [3, 1], [1, 3], [90, 120]]
  const materials = sizes.map(([width, height], i) => ({ id: String(i), physicalMm: { width, height } }))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ materials }))
  const catalog = await new StudyApi({ baseUrl: 'http://localhost/' }).materials()
  assert.deepEqual(catalog.map(m => Boolean(m.generationAdvice?.includes('SVG'))), [true, true, true, false, false, false])
  // dsh-tools 的输出快照校验不允许 undefined 属性值：普通物料必须干脆没有这个键，
  // 否则 study_list_materials 整个返回 INVALID_TOOL_OUTPUT（2026-12-10 实证回归）。
  assert.deepEqual(catalog.map(m => 'generationAdvice' in m), [true, true, true, false, false, false])
})

test('readGeneratedFile: 无扩展名的附件存档按内容识别 PNG 并补回扩展名（问题 5 回归）', async () => {
  await withTempFiles(async (dir) => {
    const objectStore = join(dir, 'attachments', 'v1', 'objects', '55')
    await mkdir(objectStore, { recursive: true })
    const hashName = '55a33e056bdb00f306051fbc7b96b79674cd87cc7f61390d8ee1228920eb578d'
    const stored = join(objectStore, hashName)
    await writeFile(stored, PNG)
    // 模型实测会传这个无扩展名路径；旧版报「只接收 PNG / JPEG…」误拒。
    const file = readGeneratedFile(stored)
    assert.equal(file.contentType, 'image/png')
    assert.equal(file.filename, hashName + '.png')
    assert.deepEqual(file.data, PNG)
  })
})

test('readGeneratedFile: savedTo 报全哈希而磁盘是短哈希时按前缀解析（问题 5 回归）', async () => {
  await withTempFiles(async (dir) => {
    const gen = join(dir, 'dsh-image-gen')
    await mkdir(gen, { recursive: true })
    const shortHash = '3f7a62e3'
    await writeFile(join(gen, `image-${shortHash}.png`), PNG)
    const reported = join(gen, 'image-3f7a62e3bc97129acecf50623925f9a7ba95d9ebefdc4d2984ce372400b9f08e.png')
    const file = readGeneratedFile(reported)
    assert.equal(file.contentType, 'image/png')
    assert.equal(file.filename, `image-${shortHash}.png`)
    // 前缀有多个候选时不能猜，必须拒绝。
    await writeFile(join(gen, 'image-3f7a62e3deadbeef.png'), PNG)
    assert.throws(() => readGeneratedFile(reported), /找不到这个文件/)
  })
})
