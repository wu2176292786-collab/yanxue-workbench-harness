/**
 * 「策划数据 → 方案 PPT」真实渲染校验（手动跑，不进 npm test——依赖 Docker 与 LibreOffice 镜像）。
 *
 * 用 backend/study 后端真实函数造一份策划快照（含缺模块、过期模块、未核算成本项），
 * 生成方案 PPTX，交给 LibreOffice 转 PDF，再抽文字、出每一页的图，核对：
 * 章节都在、三张表的表头都在、诚实口径（待确认 / 未核算 / 草案 / 目录提示）都渲染出来了、
 * 没有占位假数据。
 * 这只验证 LibreOffice，**不等于 PowerPoint 兼容性已验证**。
 *
 * 用法：node scripts/verify-proposal-render.mjs
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerDeckStudioTools } from '../src/tools.ts'
import { buildSnapshot } from '../tests/proposal-fixture.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.join(here, '..', 'output', 'proposal')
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

async function run(call, layout, fileName) {
  const planning = buildSnapshot({ missingModule: true, stale: true })
  const generated = await call('study_generate_proposal_deck', { planning, layout, filename: fileName })
  if (!generated.ok) throw new Error(`生成失败：${generated.text}`)

  const dir = layout === 'landscape_16_9' ? 'render' : `render-${layout}`
  docker('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', `/work/${dir}`, `/work/${generated.deckPath}`])
  const pdf = `/work/${dir}/${generated.deckPath.replace(/\.pptx$/, '.pdf')}`
  const text = docker('pdftotext', ['-layout', pdf, '-'])
  docker('pdftoppm', ['-r', '100', '-png', pdf, `/work/${dir}/page`])

  // pdftotext 会在中文标点两侧插空格，比对前先去掉所有空白。
  const flat = (value) => value.replace(/\s+/g, '')
  const flatText = flat(text)

  const checks = [
    { name: `[${layout}] 自检没有报文字越界`, pass: generated.outOfBoundsTextCount === 0, detail: JSON.stringify(generated.warnings) },
    { name: `[${layout}] 每一章都出现在渲染出的文字里`, pass: generated.sections.every((title) => flatText.includes(flat(title))) },
    { name: `[${layout}] 行程表表头渲染出来了`, pass: ['日期', '时间', '类型', '安排', '地点', '学习目标'].every((cell) => flatText.includes(cell)) },
    { name: `[${layout}] 资源表与成本表表头渲染出来了`, pass: ['资源', '供应商', '档期', '成本项目', '单价（元）', '小计（元）', '价格来源'].every((cell) => flatText.includes(cell)) },
    { name: `[${layout}] 未核算的成本项写的是「未核算」`, pass: flatText.includes('未核算') },
    { name: `[${layout}] 待确认的需求标出来了`, pass: flatText.includes('（待确认）') },
    { name: `[${layout}] 封面写明草案`, pass: flatText.includes('草案') },
    { name: `[${layout}] 目录说明了还有几章没列`, pass: flatText.includes('另有') && flatText.includes('未列在目录') },
    { name: `[${layout}] 封面项目名与主标签渲染出来了`, pass: flatText.includes(flat(generated.title)) && flatText.includes(flat('研 学 方 案')) },
    { name: `[${layout}] 没有占位或坏值`, pass: !/待定学校|待设置|学生0人|undefined|NaN|\[object/.test(flatText) },
  ]
  return { layout, generated, checks, text, renderDir: path.join(outDir, dir) }
}

async function main() {
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(outDir, { recursive: true })
  const call = createTools(outDir)

  const runs = [await run(call, 'landscape_16_9', '荔波方案'), await run(call, 'portrait_a4', '荔波方案A4')]
  const report = {
    renderedAt: new Date().toISOString(),
    renderer: `docker ${image}（LibreOffice + poppler）`,
    fontFace,
    powerpointVerified: false,
    decks: runs.map((item) => ({
      layout: item.layout,
      fileName: item.generated.deckPath,
      slideCount: item.generated.slideCount,
      inputRevision: item.generated.inputRevision,
      draft: item.generated.draft,
      warnings: item.generated.warnings,
      sections: item.generated.sections,
      checks: item.checks,
    })),
  }
  await fs.writeFile(path.join(outDir, 'proposal-render-check.json'), JSON.stringify(report, null, 2))

  for (const item of runs) {
    console.log(`\n== ${item.layout}：${item.generated.deckPath}，${item.generated.slideCount} 页 ==`)
    for (const check of item.checks) {
      console.log(`${check.pass ? '✔' : '✖'} ${check.name}${check.pass ? '' : ` —— ${check.detail ?? ''}`}`)
    }
    console.log(`渲染图：${path.relative(process.cwd(), item.renderDir)}/page-*.png`)
  }
  const failed = runs.flatMap((item) => item.checks).filter((check) => !check.pass)
  if (failed.length) {
    console.error('\n--- 横版 PDF 文字（前 3000 字） ---\n' + runs[0].text.slice(0, 3000))
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
