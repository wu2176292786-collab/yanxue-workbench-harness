/**
 * 零宿主演示/验证入口：
 *   node lib/cli.js examples/karst-geology-3d.json --out ../manual-demo/karst-3d --render
 * 不经过 DSH、不调用模型，用来证明「手册 JSON → DOCX → PDF」管线本身可用。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { validateManual } from './manual-schema.ts'
import { buildOfficeSpec } from './render-spec.ts'
import { OfficeRuntime, sanitizeFileName } from './office-runtime.ts'

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  if (index < 0) return fallback
  const value = process.argv[index + 1]
  return value && !value.startsWith('--') ? value : 'true'
}

async function main(): Promise<void> {
  const inputPath = process.argv[2]
  if (!inputPath || inputPath.startsWith('--')) {
    console.error('用法：node lib/cli.js <manual.json> [--out <dir>] [--python <abs python>] [--host-runtime <dir>] [--render] [--dpi 110]')
    process.exit(2)
  }
  const manual = JSON.parse(await readFile(resolve(inputPath), 'utf8'))
  const { manual: normalized, stats } = validateManual(manual)
  console.log(JSON.stringify({ step: 'validate', ok: true, chapters: stats.chapters, wordCount: stats.wordCount, tables: stats.tableCount, days: stats.dayCount, tasks: stats.taskCount }))

  const outDir = resolve(arg('out') ?? join(dirname(resolve(inputPath)), '..', 'manual-demo', 'karst-3d'))
  await mkdir(outDir, { recursive: true })
  const docxName = sanitizeFileName(normalized.meta.title, '.docx')
  const runtime = new OfficeRuntime({ pythonPath: arg('python'), hostRuntime: arg('host-runtime') })

  const created = await runtime.createDocument({ projectRoot: outDir, outputName: docxName, spec: buildOfficeSpec(normalized, { eastAsiaFont: arg('font') }) as unknown as Record<string, unknown> })
  console.log(JSON.stringify({ step: 'docx', ok: true, path: created.absolutePath, blocks: (created.report as any).block_counts, bytes: (created.report as any).size_bytes }))
  await writeFile(join(outDir, 'manual.json'), JSON.stringify(normalized, null, 2))

  const pdf = await runtime.convertToPdf({ projectRoot: outDir, docxName: created.relativePath })
  if (!pdf.ok) {
    console.log(JSON.stringify({ step: 'pdf', ok: false, reason: pdf.reason }))
    process.exitCode = 3
    return
  }
  console.log(JSON.stringify({ step: 'pdf', ok: true, path: pdf.absolutePath, pages: pdf.pageCount, backend: pdf.backend, missingFonts: pdf.missingFonts }))

  const fontReport = await runtime.inspectPdfFonts(pdf.absolutePath).catch((error): any => ({ ok: false, error: String(error) }))
  console.log(JSON.stringify({
    step: 'fonts', ok: fontReport.ok, usable: fontReport.usable ?? null, reason: fontReport.reason ?? null,
    hasCjkText: fontReport.hasCjkText ?? null, hasCjkFont: fontReport.hasCjkFont ?? null,
    fonts: (fontReport.fonts ?? []).map((font: any) => font.baseFont),
  }))
  const pdfUsable = fontReport.ok ? fontReport.usable !== false : true
  const warnings: string[] = []
  if (pdf.missingFonts.length) warnings.push(`PDF 已用替代字体渲染（文档声明但本机未安装：${pdf.missingFonts.join('、')}）`)
  if (!pdfUsable) warnings.push('PDF 字体自检失败：文档含中文但没有嵌入中文字体，PDF 不提供')

  const result = {
    id: 'karst-3d', title: normalized.meta.title, createdAt: new Date().toISOString(),
    docx: created.absolutePath, pdf: pdfUsable ? pdf.absolutePath : null,
    docxUrl: `/study-manual/files/karst-3d/${encodeURIComponent(created.relativePath)}`,
    pdfUrl: pdfUsable ? `/study-manual/files/karst-3d/${encodeURIComponent(pdf.relativePath)}` : null,
    pageCount: pdf.pageCount ?? null, ...stats, warnings,
    pdfUsable, pdfBlockedReason: pdfUsable ? null : 'PDF 没有嵌入中文字体（会渲染成白纸）',
  }
  await writeFile(join(outDir, 'result.json'), JSON.stringify(result, null, 2))

  if (arg('render') === 'true') {
    const rendered = await runtime.renderPdfPages({ pdfPath: pdf.absolutePath, outputDir: join(outDir, 'pages'), dpi: Number(arg('dpi') ?? 110) })
    console.log(JSON.stringify({ step: 'render', ok: true, pages: rendered.pages.length, missingFonts: rendered.missingFonts }))
  }
}

main().catch(error => {
  console.error(JSON.stringify({ step: 'error', code: (error as any)?.code, message: (error as Error).message, issues: (error as any)?.issues }))
  process.exit(1)
})
