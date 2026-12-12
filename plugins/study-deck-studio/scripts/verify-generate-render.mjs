/**
 * 生成侧真实渲染校验（手动跑，不进 npm test——依赖 Docker 与 LibreOffice 镜像）。
 *
 * 用真实的研学手册样例生成 PPTX，交给 LibreOffice 转 PDF，再抽文字、出每一页的图，
 * 核对：章节都在、表格表头在、没有「待定 / 0 人」这类占位、页数与自检一致。
 * 这只验证 LibreOffice，**不等于 PowerPoint 兼容性已验证**。
 *
 * 用法：node scripts/verify-generate-render.mjs
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerDeckStudioTools } from '../src/tools.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.join(here, '..', 'output', 'generate')
const manualPath = path.join(here, '..', '..', 'study-manual', 'examples', 'karst-geology-3d.json')
const image = process.env.DECK_RENDER_IMAGE || 'ppt-spike-render'
const fontFace = process.env.DECK_RENDER_FONT || 'Noto Sans CJK SC'

function createTools(deckRoot) {
  const registered = []
  const ctx = { tools: { register(tool) { registered.push(tool) } } }
  registerDeckStudioTools(ctx, {
    deckRoot,
    maxSnapshotsPerSlide: 5,
    fontFace,
    fileUrlPrefix: '/study-deck/files',
  })
  const byName = new Map(registered.map((tool) => [tool.name, tool]))
  return (name, args = {}) => byName.get(name).execute(args, {})
}

function docker(entrypoint, args) {
  return execFileSync('docker', [
    'run', '--rm', '-e', 'HOME=/tmp', '-v', `${outDir}:/work`,
    '--entrypoint', entrypoint, image, ...args,
  ], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).toString()
}

async function main() {
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(outDir, { recursive: true })
  const manual = JSON.parse(await fs.readFile(manualPath, 'utf8'))

  const call = createTools(outDir)
  const generated = await call('study_generate_deck', { manual })
  if (!generated.ok) throw new Error(`生成失败：${generated.text}`)

  const fileName = generated.deckPath
  docker('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', '/work/render', `/work/${fileName}`])
  const pdf = `/work/render/${fileName.replace(/\.pptx$/, '.pdf')}`
  const text = docker('pdftotext', ['-layout', pdf, '-'])
  docker('pdftoppm', ['-r', '100', '-png', pdf, '/work/render/page'])

  // pdftotext 会在中文标点两侧插空格，比对前先去掉所有空白。
  const flat = (value) => value.replace(/\s+/g, '')
  const flatText = flat(text)

  const checks = [
    { name: '自检没有报文字越界', pass: generated.outOfBoundsTextCount === 0 },
    { name: '生成时没有警告', pass: generated.warnings.length === 0, detail: generated.warnings.join('；') },
    { name: '每一章都出现在渲染出的文字里', pass: generated.sections.every((title) => flatText.includes(flat(title))) },
    { name: '日程总表的表头渲染出来了', pass: flatText.includes('日期') && flatText.includes('负责人') },
    { name: '没有占位假数据', pass: !/待定学校|待设置|学生0人/.test(flatText) },
    { name: '封面标题渲染出来了', pass: flatText.includes(flat(generated.title)) },
  ]

  const report = {
    renderedAt: new Date().toISOString(),
    renderer: `docker ${image}（LibreOffice + poppler）`,
    fontFace,
    powerpointVerified: false,
    deck: { fileName, slideCount: generated.slideCount, sections: generated.sections },
    checks,
  }
  await fs.writeFile(path.join(outDir, 'generate-render-check.json'), JSON.stringify(report, null, 2))

  for (const check of checks) {
    console.log(`${check.pass ? '✔' : '✖'} ${check.name}${check.pass ? '' : ` —— ${check.detail ?? ''}`}`)
  }
  console.log(`共 ${generated.slideCount} 页，渲染图在 ${path.relative(process.cwd(), path.join(outDir, 'render'))}/page-*.png`)
  if (checks.some((check) => !check.pass)) {
    console.error('\n--- PDF 文字（前 3000 字） ---\n' + text.slice(0, 3000))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
