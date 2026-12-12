import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSimpleOfficeSpec } from './simple-doc-render.ts'
import { storedSource, type StoredInput } from './stored-source.ts'
import type { OfficeRuntime } from './office-runtime.ts'

// Cover uses only validated theme, audience and version. Missing slots are explicitly
// identified, not invented. Teacher operational chapters retain their own names.
export const chapterOrder = {
  student: ['intro','destinations','schedule','daily','tasks','safety','packing','evaluation','appendix'],
  teacher: ['staffing','destinations','schedule','daily','guidance','emergency','rollcall','evaluation','appendix'],
}
export async function storedOffice(input: StoredInput & { format:'docx'|'pdf' }, runtime: OfficeRuntime,
  config: { fontFamily?: string; studyApiBase?: string; fetchImpl?: typeof fetch }) {
  const { format } = input
  if (format !== 'docx' && format !== 'pdf') throw new Error('请选择 Word 或 PDF。')
  const source = await storedSource(input, config)
  const sections = chapterOrder[input.audience].flatMap(key => source.sections.filter(s => s.key === key))
  const spec = buildSimpleOfficeSpec({
    meta: { title:source.title, subtitle:'第 ' + input.handbookVersion + ' 版 · ' + source.pending },
    sections,
  }, { eastAsiaFont:config.fontFamily })
  const projectRoot = await mkdtemp(join(tmpdir(),'stored-office-'))
  try {
    const word = await runtime.createDocument({ projectRoot, outputName:'handbook.docx', spec:{ ...spec } })
    if (format === 'docx') return await source.publish(await readFile(word.absolutePath), format)
    const pdf = await runtime.convertToPdf({ projectRoot, docxName:word.relativePath })
    if (!pdf.ok) throw new Error('PDF 转换未成功，请稍后重试或单独制作 Word。')
    const checked = await runtime.inspectPdfFonts(pdf.absolutePath)
    if (!checked.ok || !checked.usable || !checked.hasCjkText || !checked.hasCjkFont) throw new Error('中文显示核验未通过，不能交付此 PDF，请先制作 Word。')
    return await source.publish(await readFile(pdf.absolutePath), format)
  } finally { await rm(projectRoot, { recursive:true, force:true }) }
}
