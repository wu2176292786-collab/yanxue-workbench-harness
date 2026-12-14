import { verifiedDeckWrite } from './browser.ts'
/**
 * 研学演示文稿插件：生成 + 手术精修。
 *
 * 生成：手册 JSON → PPTX、策划数据 → 方案 PPTX（都是原生可编辑元素，没有整页截图）。
 * 精修：让 Agent 看着真实 PPTX 的页面元素清单，对某一页做「只动点名元素」的修改，并能撤销。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { constants, realpathSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createOfflineShowcasePilot, SHOWCASE_API } from './showcase-pilot.ts'
import { createLiveImageGateway } from './showcase-live-gateway.ts'
import { createLiveShowcase } from './showcase-live.ts'
import { createStageAttachments } from './stage-attachments.ts'
import { createStagePreview } from './stage-preview.ts'
import { DeckFileError } from './deck-file.ts'
import { registerDeckStudioTools } from './tools.ts'

export const name = 'dsh-study-deck-studio'
export const inject = ['tools', 'skills', 'webServer']

export interface Config {
  /** 演示文稿根目录；缺省 harness-poc/deck-studio。工具只能读写这个目录里的 .pptx。 */
  deckRoot?: string
  /** 每页保留的撤销快照份数，缺省 5。 */
  maxSnapshotsPerSlide?: number
  /** 生成 PPT 的正文字体；缺省 PingFang SC（macOS）。Linux/Windows 部署改成 Noto Sans CJK SC 或微软雅黑。 */
  fontFamily?: string
  /** 研学数据后端地址（方案 PPT 自己读策划数据用）；缺省读 YX_STUDY_API_BASE，再不行本机 8896。 */
  studyApiBase?: string
}

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = resolve(here, '..')
const defaultDeckRoot = resolve(here, '..', '..', '..', 'deck-studio')
const FILE_PREFIX = '/study-deck/files'

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

export function apply(ctx: Context, config: Config = {}): void {
  const deckRoot = resolve(config.deckRoot ?? defaultDeckRoot)
  mkdirSync(deckRoot, { recursive: true })

  const attachments = createStageAttachments()
  registerDeckStudioTools(ctx, {
    deckRoot,
    maxSnapshotsPerSlide: config.maxSnapshotsPerSlide ?? 5,
    fontFace: config.fontFamily ?? 'PingFang SC',
    fileUrlPrefix: FILE_PREFIX,
    studyApiBase: config.studyApiBase,
    readStageImage: attachments.read,
  })

  const preview = createStagePreview(realpathSync(deckRoot), { base: config.studyApiBase })

  // Only explicitly selected synthetic project + artifact; no paid mode in this wiring.
  const offline = process.env.YX_PPT_SHOWCASE_MODE === 'offline-fixture' &&
    process.env.YX_PPT_SHOWCASE_FIXTURE_PROJECT && process.env.YX_PPT_SHOWCASE_FIXTURE_ARTIFACT
    ? createOfflineShowcasePilot({ project:process.env.YX_PPT_SHOWCASE_FIXTURE_PROJECT, artifact:process.env.YX_PPT_SHOWCASE_FIXTURE_ARTIFACT,
        deckRoot:realpathSync(deckRoot), studyApiBase:config.studyApiBase, ocrExecutable:process.env.YX_PPT_SHOWCASE_OCR_EXE,
        runtime:process.env.YX_PPT_HOST_RUNTIME || resolve(here,'..','..','..','runtime') })
    : null
  if(offline) ctx.effect(()=>()=>{void offline.close()})
  const tenant=process.env.YX_TENANT_ID?.trim()
  const host=process.env.YX_INSTANCE_HOST?.trim()
  // Compatibility: a mirrored or prewarmed instance must not open a paid path.
  const enabledTenant=process.env.YX_PPT_SHOWCASE_TENANT
  const gateway=process.env.YX_PPT_SHOWCASE_MODE==='live' && tenant &&
    (enabledTenant==='all'||tenant===enabledTenant) && host && /^[a-z0-9.-]{3,253}$/.test(host)
    ? createLiveImageGateway(process.env) : null
  const live=gateway&&tenant&&host ? createLiveShowcase({gateway,tenant,host,deckRoot:realpathSync(deckRoot),
    batchEnabled:process.env.YX_PPT_BATCH_ENABLED==='1',
    studyApiBase:config.studyApiBase,ocrExecutable:process.env.YX_PPT_SHOWCASE_OCR_EXE,
    runtime:process.env.YX_PPT_HOST_RUNTIME || resolve(here,'..','..','..','runtime')}) : null
  if(live)ctx.effect(()=>()=>{void live.close()})

  // 下载/预览：让生成的 PPTX 有真实链接，策划工作台登记成果时要用。
  ctx.effect(() =>
    (ctx as any).webServer.register({
      kind: 'prefix',
      path: '/study-deck',
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        try {
          if (req.method === 'POST') {
            const verified = await verifiedDeckWrite(req).catch(() => null)
            if (!verified) return json(res, 403, { message: '请在当前工作台展播页面操作。' })
            req = verified
          }
          if (url.pathname===SHOWCASE_API || url.pathname.startsWith(SHOWCASE_API+'/')) {
            if(live) return live.handler(req,res,url)
            if(offline) return offline.handler(req,res,url)
            json(res,404,{message:'此工作台未开启放映试点。'});return
          }
          if (req.method === 'GET' && url.pathname.startsWith(`${FILE_PREFIX}/`)) {
            const rest = decodeURIComponent(url.pathname.slice(FILE_PREFIX.length + 1))
            if (!/^[^./\\\x00-\x1f][^/\\\x00-\x1f]*\.pptx$/i.test(rest)) {
              json(res, 400, { error: 'invalid_path', message: '文件路径无效' })
              return
            }
            const filePath = join(realpathSync(deckRoot), rest)
            const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
            const stat = await handle?.stat().catch(() => null)
            if (!handle || !stat?.isFile()) {
              await handle?.close()
              json(res, 404, { error: 'not_found', message: '文件不存在' })
              return
            }
            res.writeHead(200, {
              'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(filePath.split('/').pop() ?? 'deck.pptx')}`,
              'content-length': String(stat.size),
              'cache-control': 'private, max-age=60',
            })
            const stream = handle.createReadStream()
            res.once('close', () => stream.destroy())
            stream.on('error', () => res.destroy()).pipe(res)
            return
          }
          if (req.method === 'POST' && url.pathname === '/study-deck/api/stage/attachment') {
            res.setHeader('cache-control', 'private, no-store')
            const project = url.searchParams.get('project') ?? '', artifact = url.searchParams.get('artifact') ?? ''
            const version = url.searchParams.get('version') ?? ''
            if (req.headers['sec-fetch-site'] !== 'same-origin' || !/^[a-f0-9]{64}$/.test(version)) {
              json(res, 403, { message: '请从当前项目展播添加图片。' })
              return
            }
            try {
              const info = await preview(project, artifact, undefined, version)
              if (!info.editable) throw new DeckFileError('read_only', '这份文稿不能编辑。')
              json(res, 201, { attachment: await attachments.add(req, { project, artifact, version }) })
            } catch (error) {
              json(res, 400, { message: error instanceof DeckFileError ? error.message : '图片暂时没有上传，请刷新后重试。' })
            }
            return
          }
          if (req.method === 'GET' && url.pathname === '/study-deck/api/stage') {
            res.setHeader('cache-control', 'private, no-store')
            const rawPage = url.searchParams.get('page')
            try {
              const result = await preview(url.searchParams.get('project') ?? '', url.searchParams.get('artifact') ?? '',
                rawPage === null ? undefined : Number(rawPage), url.searchParams.get('version') ?? undefined)
              if (result.image) {
                res.writeHead(200, { 'content-type': 'image/png', 'x-content-type-options': 'nosniff' })
                res.end(result.image)
              } else json(res, 200, result)
            } catch (error) {
              const code = error instanceof DeckFileError ? error.code : 'preview_unavailable'
              const status = code === 'preview_changed' ? 409 : code === 'preview_busy' || code === 'preview_unavailable' ? 503 : 404
              json(res, status, { error: code, message: code.startsWith('preview_') && error instanceof DeckFileError
                ? error.message : '暂时无法排版预览；你仍可以下载原始 PPTX。' })
            }
            return
          }
          if (req.method === 'GET' && url.pathname === '/study-deck/api/health') {
            json(res, 200, {
              ok: true,
              deckRoot,
              tools: [
                'study_list_decks',
                'study_inspect_slide',
                'study_edit_slide',
                'study_undo_slide',
                'study_generate_deck',
                'study_generate_proposal_deck',
                'study_generate_handbook_deck',
              ],
            })
            return
          }
          json(res, 404, { error: 'not_found', message: '没有这个操作' })
        } catch (error) {
          json(res, 500, { error: 'internal', message: (error as Error).message })
        }
      },
    })
  )

  // 构建后入口在 lib/，源码直接跑（测试）时在 src/：两种位置都找一下。
  const skillFile = [join(pluginRoot, 'skills'), join(pluginRoot, '..', 'skills')]
    .map((dir) => join(dir, 'study-deck-studio', 'SKILL.md'))
    .find((file) => existsSync(file))
  if (!skillFile) {
    throw new Error('dsh-study-deck-studio: 找不到技能文件 skills/study-deck-studio/SKILL.md')
  }
  ctx.effect(() =>
    (ctx as any).skills.register({
      name: 'study-deck-studio',
      description:
        '做 PPT 的用法：把手册或策划数据生成 PPTX，以及在已有 PPT 上只改点名的那一处（先看一页有哪些元素，再改，最后能撤销）。用户说「把这份手册做成 PPT」「把这次策划做成方案 PPT」「把第 3 页的标题改成…」「把那个数字改成…」时加载。',
      content: readFileSync(skillFile, 'utf8'),
      source: 'runtime',
    })
  )
}
