import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../src/index.ts'
import { OfficeRuntime } from '../src/office-runtime.ts'

test('手册工具在排版前拒绝缺章稿，成功的字体替换静默，正文不可见时只提供 Word', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'manual-delivery-'))
  t.after(() => rm(outputDir, { recursive:true, force:true }))
  const tools = new Map()
  apply({ tools: { register(tool: any) { tools.set(tool.name, tool) } }, effect() {} } as any, { outputDir })
  const generate = tools.get('study_generate_manual').execute
  const manual = { tasks: [{ title:'观察' }], safety: { rules:['随队行动'] }, evaluation: { summary:'交流记录' } }
  const filename = '> # **科学探索**]'
  await assert.rejects(generate({ manual: { ...manual, safety: {} }, filename }, {}), /请补写安全/)
  assert.deepEqual(await readdir(outputDir), [])
  t.mock.method(OfficeRuntime.prototype, 'createDocument', async ({ projectRoot, outputName }) => {
    await mkdir(projectRoot, { recursive: true })
    assert.equal(outputName, '科学探索.docx')
    return { relativePath: outputName }
  })
  t.mock.method(OfficeRuntime.prototype, 'convertToPdf', async () => ({ ok:true, relativePath:'科学探索.pdf', absolutePath:join(outputDir, '科学探索.pdf'), missingFonts:['宋体'] }))
  const inspect = t.mock.method(OfficeRuntime.prototype, 'inspectPdfFonts', async () => ({ ok:true, usable:true }))
  const result = await generate({ manual, filename }, {})
  assert.equal(result.title, '科学探索')
  assert.ok(result.pdfUrl)
  assert.doesNotMatch(result.warnings.join(' '), /字体/)
  inspect.mock.mockImplementation(async () => ({ ok:true, usable:false, reason:'no_text_font' }))
  const blocked = await generate({ manual, filename }, {})
  assert.equal(blocked.pdfUrl, null)
  assert.match(blocked.pdfBlockedReason, /请先下载 DOCX/)
})
