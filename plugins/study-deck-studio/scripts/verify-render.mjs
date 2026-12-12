/**
 * 真实渲染校验（手动跑，不进 npm test——它依赖 Docker 和 LibreOffice 镜像）。
 *
 * 目的：证明「改过的 PPTX」不是只在 XML 层面看起来对，而是真的能被办公软件打开、
 * 文字真的变了、别的页真的没动。用 LibreOffice 转 PDF，再用 poppler 抽文字、出图。
 *
 * 用法：node scripts/verify-render.mjs
 * 依赖：docker 里有 ppt-spike-render 镜像（debian + LibreOffice + poppler-utils）。
 * 注意：这只验证 LibreOffice，**不等于 PowerPoint 兼容性已验证**。
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFixtureDeck, FIXTURE_TEXT } from '../tests/fixture.ts'
import { registerDeckStudioTools } from '../src/tools.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.join(here, '..', 'output')
const image = process.env.DECK_RENDER_IMAGE || 'ppt-spike-render'

function createTools(deckRoot) {
  const registered = []
  const ctx = { tools: { register(tool) { registered.push(tool) } } }
  registerDeckStudioTools(ctx, { deckRoot, maxSnapshotsPerSlide: 5 })
  const byName = new Map(registered.map((tool) => [tool.name, tool]))
  return (name, args = {}) => byName.get(name).execute(args, {})
}

function docker(entrypoint, args) {
  return execFileSync('docker', [
    'run', '--rm', '-e', 'HOME=/tmp', '-v', `${outDir}:/work`,
    '--entrypoint', entrypoint, image, ...args,
  ], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).toString()
}

function renderDeck(fileName, tag) {
  docker('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', `/work/render-${tag}`, `/work/${fileName}`])
  const pdf = `/work/render-${tag}/${fileName.replace(/\.pptx$/, '.pdf')}`
  const text = docker('pdftotext', ['-layout', pdf, '-'])
  docker('pdftoppm', ['-r', '110', '-png', pdf, `/work/render-${tag}/page`])
  return { tag, text, pngs: [`render-${tag}/page-1.png`, `render-${tag}/page-2.png`] }
}

async function main() {
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(outDir, { recursive: true })

  const before = 'before.pptx'
  const after = 'after.pptx'
  await buildFixtureDeck(path.join(outDir, before))
  await fs.copyFile(path.join(outDir, before), path.join(outDir, after))

  const call = createTools(outDir)
  const edited = await call('study_edit_slide', {
    deckPath: after,
    slideIndex: 1,
    patch: {
      changeSummary: '改标题与价格，并把价格挪到右侧',
      updateTexts: [
        { idx: 0, newText: '研学实践宝 · 桂林岩溶科考（改后）' },
        { idx: 2, newText: '¥ 1,180 / 人' },
      ],
      moveResize: [{ idx: 2, x: 4.2, y: 2.2 }],
    },
  })
  if (!edited.ok || !edited.xmlChanged) throw new Error(`编辑没生效：${edited.text}`)

  const beforeRender = renderDeck(before, 'before')
  const afterRender = renderDeck(after, 'after')

  const checks = [
    {
      name: '改后的标题出现在渲染结果里',
      pass: afterRender.text.includes('桂林岩溶科考（改后）'),
    },
    {
      name: '改前的标题不再出现',
      pass: !afterRender.text.includes(FIXTURE_TEXT.title),
    },
    {
      name: '新价格出现、旧价格消失',
      pass: afterRender.text.includes('1,180') && !afterRender.text.includes('1,280'),
    },
    {
      name: '第二页文字没变',
      pass:
        beforeRender.text.includes(FIXTURE_TEXT.secondPage) &&
        afterRender.text.includes(FIXTURE_TEXT.secondPage),
    },
    {
      name: '未改的富文本两段样式仍都在（压平数应为 0）',
      pass: edited.flattenedRunCount === 0 && afterRender.text.includes(FIXTURE_TEXT.richTail),
    },
  ]

  const report = {
    renderedAt: new Date().toISOString(),
    renderer: `docker ${image}（LibreOffice + poppler）`,
    powerpointVerified: false,
    edit: {
      changeSummary: edited.changeSummary,
      counts: {
        textUpdatedCount: edited.textUpdatedCount,
        movedCount: edited.movedCount,
        flattenedRunCount: edited.flattenedRunCount,
      },
      snapshotId: edited.snapshotId,
    },
    checks,
    images: { before: beforeRender.pngs, after: afterRender.pngs },
  }
  await fs.writeFile(path.join(outDir, 'render-check.json'), JSON.stringify(report, null, 2))

  for (const check of checks) console.log(`${check.pass ? '✔' : '✖'} ${check.name}`)
  console.log(`渲染图：${[...beforeRender.pngs, ...afterRender.pngs].map((p) => path.join('output', p)).join(' ')}`)
  if (checks.some((check) => !check.pass)) {
    console.error('\n--- 改后 PDF 文字 ---\n' + afterRender.text)
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
