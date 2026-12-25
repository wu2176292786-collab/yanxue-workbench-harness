/** 「超分印刷 PDF」一键链纯逻辑：自动入单、写回、版本守卫的顺序与诚实报错。用假的后端。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { printableShape, runPrintQuick } from '../src/client/studio/print-quick.ts'
import { MATERIAL_BY_ID } from '../src/client/studio/materials.ts'
import type { SheetItem } from '../src/client/studio/sheet-api.ts'

const banner = MATERIAL_BY_ID.get('banner')!
const ROW: SheetItem = {
  rowId: 'pm_1', supported: true, materialId: 'banner', projectMaterialId: 'banner', name: '研学条幅', quantity: 1,
  size: { ...banner.sizes[7]!, text: '800 × 70 cm', ratio: '80 : 7', index: 7 },
  values: { title: '六朝古都' }, sources: {}, style: '', extra: '',
  missing: [], addedBy: 'user', confirmed: true, state: 'ready', stateLabel: '可以生成', next: 'generate', changedAfterArchive: false, assetId: null, revision: 3, artworkEnabled: true,
}
const form = () => ({ materialId: 'banner', picked: 7 as number | 'custom', size: banner.sizes[7]!, values: { title: '六朝古都' }, style: '', extra: '' })
// PNG 魔法字节的 base64——previewPrint 只认这个前缀。
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const pngBlob = () => new Blob([Uint8Array.from(atob(PNG_B64), c => c.charCodeAt(0))], { type: 'image/png' })

const fake = (handler: (url: string, init: RequestInit) => { status?: number; json: unknown }) => {
  const seen: { url: string; method: string }[] = []
  const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET' })
    const { status = 200, json } = handler(String(url), init ?? {})
    return new Response(JSON.stringify(json), { status })
  }) as typeof fetch
  return { impl, seen }
}

const proofBody = (rowId: string, revision: number) => ({
  projectId: 'p_1', rowId, revision, mode: 'standard',
  proofId: 'a'.repeat(64), label: 'x', title: 'x', width: 100, height: 50,
  print: { effective: 75, minimum: 75, pass: true }, baseScan: 'residue', physical: null, cropped: false, offRatio: false, visualRevision: null,
  data: PNG_B64,
})

test('内容不在清单：自动入单后再走写回→预览→制版，反馈标记 joined', async () => {
  const fresh = { ...ROW, rowId: 'pm_new', revision: 1 }
  // 区分 preview 与 press：press 带 printAction=press 时返回 job
  const backend2 = fake((url, init) => {
    if (url.includes('/artwork')) {
      const fd = init.body as FormData
      if (fd.get('printAction') === 'press') return { json: { ...proofBody('pm_new', 1), job: { id: 'job_1', state: 'queued', progress: 0 } } }
      return { json: proofBody('pm_new', 1) }
    }
    return { json: { changed: true, item: fresh } }
  })
  let ensured = 0
  const result = await runPrintQuick({
    projectId: 'p_1', row: null,
    ensureRow: async () => { ensured++; return fresh },
    form, readCanvas: async () => pngBlob(), openedRevision: null,
    signal: new AbortController().signal, f: backend2.impl,
  })
  assert.equal(ensured, 1)
  assert.equal(result.joined, true)
  assert.equal(result.queued.state, 'queued')
  const methods = backend2.seen.map(s => s.method + ' ' + s.url.replace('/study/api/projects/p_1/studio/sheet/items/', ''))
  assert.deepEqual(methods, ['PATCH pm_new', 'POST pm_new/artwork', 'POST pm_new/artwork'])
})

test('行已在清单：不再入单；版本不符时一针不发的诚实报错', async () => {
  const backend = fake((url, init) => {
    if (url.includes('/artwork')) {
      const fd = init.body as FormData
      if (fd.get('printAction') === 'press') return { json: { ...proofBody('pm_1', 3), job: { id: 'job_2', state: 'ready', progress: 100 } } }
      return { json: proofBody('pm_1', 3) }
    }
    return { json: { changed: true, item: ROW } }
  })
  let ensured = 0
  const result = await runPrintQuick({
    projectId: 'p_1', row: ROW,
    ensureRow: async () => { ensured++; return ROW },
    form, readCanvas: async () => pngBlob(), openedRevision: 3,
    signal: new AbortController().signal, f: backend.impl,
  })
  assert.equal(ensured, 0)
  assert.equal(result.joined, false)

  const backend3 = fake(() => ({ json: {} }))
  await assert.rejects(runPrintQuick({
    projectId: 'p_1', row: ROW, ensureRow: async () => ROW,
    form, readCanvas: async () => pngBlob(), openedRevision: 2,
    signal: new AbortController().signal, f: backend3.impl,
  }), /已经更新/)
  assert.equal(backend3.seen.length, 0)
})

test('入单失败与缺 ensureRow 都诚实报错；结构门禁不认未确认行', async () => {
  await assert.rejects(runPrintQuick({
    projectId: 'p_1', row: null, ensureRow: undefined,
    form, readCanvas: async () => pngBlob(), openedRevision: null,
    signal: new AbortController().signal, f: fake(() => ({ json: {} })).impl,
  }), /加入清单/)
  await assert.rejects(runPrintQuick({
    projectId: 'p_1', row: null, ensureRow: async () => null,
    form, readCanvas: async () => pngBlob(), openedRevision: null,
    signal: new AbortController().signal, f: fake(() => ({ json: {} })).impl,
  }), /没有加入清单/)
  assert.equal(printableShape(ROW), true)
  assert.equal(printableShape({ ...ROW, confirmed: false }), false)
  assert.equal(printableShape({ ...ROW, missing: ['date'] }), true, '缺失字段不由客户端挡（写回可治愈，服务端权威校验）')
})
