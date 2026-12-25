import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { StudyApiError, type StudyApi, type BackgroundJob, type StudioDispatchResult } from './study-api.ts'
import { executeApproved } from './approved-image.ts'
import { readGeneratedFile, resolveExistingFile } from './asset-file.ts'
import { resolveTenantToken } from './tenant-headers.ts'

type Worker = {
  api: StudyApi
  tools: Pick<Context['tools'], 'get'>
  price: (model: string, signal: AbortSignal) => Promise<number>
  attachment?: (ref: unknown, signal: AbortSignal) => Promise<Uint8Array>
  ready?: () => boolean
}
export function instancePrices(configUrl: string, token: string) {
  const url = new URL('/internal/instance-pricing', configUrl)
  return async (model: string, signal: AbortSignal) => {
    const response = await fetch(url, {
      headers: { authorization: 'Bearer ' + token },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    })
    if (!response.ok) throw Error('积分目录不可用')
    const { imageModels } = (await response.json()) as {
      imageModels: { model: string; creditsPerImage: number }[]
    }
    const price = imageModels.find((m) => m.model === model)?.creditsPerImage
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) throw Error('未找到模型单价')
    return price
  }
}

// One attempt per consumed approval. A timeout after the CAS is never an invitation to call the model again.
export async function processJob(worker: Worker, job: BackgroundJob, stop: AbortSignal) {
  const { api, tools, price } = worker
  const { projectId, rowId } = job
  const signal = AbortSignal.any([stop, AbortSignal.timeout(10 * 60_000)])
  let workspace: string | undefined
  let key: string | undefined
  let revision: number | undefined
  let rawAssetId: string | undefined
  let reason = 'preflight'
  try {
    workspace = await realpath(await mkdtemp(join(tmpdir(), 'yx-material-')))
    const exec = { signal, agent: { session: { header: { cwd: workspace } } } }
    const image = await executeApproved(api, tools, projectId, rowId, exec, {
      job,
      async checkPrice() {
        reason = 'price'
        if ((await price(job.model, signal)) !== job.price) throw Error('单价变化')
        reason = 'outdated'
      },
      claimed(claim: StudioDispatchResult) {
        key = claim.generationKey
        revision = claim.item.revision
        reason = 'unknown'
      },
    })
    reason = 'save'
    if (revision === undefined) throw Error('未返回版本')
    let savedTo = image.savedTo
    if (!savedTo && image.result?.attachment && worker.attachment) {
      const bytes = await worker.attachment(image.result.attachment, signal)
      savedTo = join(workspace, 'attachment')
      await writeFile(savedTo, bytes, { flag: 'wx' })
    }
    if (!savedTo) throw Error('未返回文件')
    const path = resolve(workspace, savedTo)
    if (!path.startsWith(workspace + sep)) throw Error('工作区外文件')
    const file = await realpath(resolveExistingFile(path) ?? path)
    if (!file.startsWith(workspace + sep)) throw Error('工作区外文件')
    const raw = readGeneratedFile(file)
    if (!['image/png', 'image/jpeg'].includes(raw.contentType)) throw Error('不是可用的图片')
    const ext = raw.contentType === 'image/png' ? '.png' : '.jpg'
    const name = job.runId + '-' + rowId
    const base = await api.uploadAsset(
      { ...raw, projectId, filename: name + '-底图' + ext, source: 'studio-background', tags: ['生成底图'] },
      signal
    )
    rawAssetId = base.asset.id
    const item = (await api.sheet(projectId, signal)).items.find((row) => row.rowId === rowId)
    if (!item || item.revision !== revision || item.run?.id !== job.runId || !item.run.valid || item.assetId)
      throw Error('清单已变化')
    const composed = await api.composeCandidate(job, revision, raw, signal)
    const candidate = await api.uploadAsset(
      {
        ...composed,
        filename:
          item.name.slice(0, 50).replaceAll('/', '-') +
          '-候选' +
          (composed.contentType === 'image/png' ? '.png' : '.jpg'),
        source: 'studio-candidate',
        tags: ['待验收'],
        projectId,
        materialRowId: rowId,
        materialId: item.projectMaterialId,
      },
      signal
    )
    await api.reportBackground(
      job,
      { state: 'candidate', revision, generationKey: key, rawAssetId, candidateAssetId: candidate.asset.id },
      signal
    )
  } catch (error) {
    if (
      !key &&
      error instanceof StudyApiError &&
      ['revision_conflict', 'already_dispatched', 'background_conflict', 'not_approved'].includes(error.code)
    )
      return
    if (!key && stop.aborted) return
    if (!key && error instanceof StudyApiError && error.code === 'approval_outdated') reason = 'outdated'
    if (key && reason === 'unknown') {
      const detail = String((error as { code?: unknown })?.code) + ' ' + String(error)
      if (detail.includes('credits_insufficient')) reason = 'credits_insufficient'
      else if (detail.includes('budget_exhausted')) reason = 'budget_exhausted'
    }
    try {
      await api.reportBackground(
        job,
        { state: 'failed', reason, generationKey: key, rawAssetId },
        AbortSignal.timeout(12000)
      )
    } catch (e) {
      if (!(e instanceof StudyApiError && [404, 409].includes(e.status))) throw e
    }
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true })
  }
}

// No browser or chat heartbeat. On reload only queued rows are discoverable.
export function startBackground(worker: Worker, warn: () => void, interval = 6000, parallel = 1) {
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const poll = async () => {
    try {
      if (worker.ready && !worker.ready()) {
        timer = setTimeout(poll, interval)
        timer.unref()
        return
      }
      const { jobs } = await worker.api.pendingBackground(
        AbortSignal.any([stop.signal, AbortSignal.timeout(12000)])
      )
      // A batch remains serial. Higher concurrency may only process independent batches.
      await Promise.all(jobs.slice(0, parallel).map((job) => processJob(worker, job, stop.signal).catch(warn)))
    } catch {
      if (!stop.signal.aborted) warn()
    }
    if (!stop.signal.aborted) {
      timer = setTimeout(poll, interval)
      timer.unref()
    }
  }
  timer = setTimeout(poll, interval)
  timer.unref()
  return () => {
    stop.abort()
    clearTimeout(timer)
  }
}

export function installBackground(ctx: Context, api: StudyApi) {
  const { YX_PLATFORM_CONFIG_URL: url, YX_PLATFORM_CONFIG_TOKEN: token } = process.env
  // The worker runs outside the foreground tool guard. Pilot tasks are text only.
  if (process.env.YX_EXPERT_PROFILE === 'study-experts' ||
      process.env.NODE_ENV !== 'production' || process.env.YX_STUDIO_BACKGROUND !== 'on' || !url || !token)
    return { status: async () => ({ enabled: false }) }
  const price = instancePrices(url, token)
  let lastSuccess = 0
  const worker: Worker = { api, tools: ctx.tools, price, ready: () => !!resolveTenantToken() }
  ctx.inject(['attachments'], (scope) => {
    const service = (scope as any).attachments
    if (typeof service?.readImage !== 'function') return
    worker.attachment = async (ref, signal) => (await service.readImage(ref, signal)).data
    return () => {
      worker.attachment = undefined
    }
  })
  const parallel = Number(process.env.YX_STUDIO_BACKGROUND_CONCURRENCY)
  ctx.effect(() =>
    startBackground(
      worker,
      () => ctx.logger.warn('后台物料任务查询或回写失败，请检查实例凭据及清单状态'),
      6000,
      [2, 3].includes(parallel) ? parallel : 1
    )
  )
  return {
    status: async (_req: unknown, request: URL) => {
      const model = request.searchParams.get('model') ?? ''
      if (
        !resolveTenantToken() ||
        !ctx.tools.get(request.searchParams.get('hero') === '1' ? 'edit_image' : 'generate_image')
      )
        throw new StudyApiError(503, 'not_ready', '后台生图工具未就绪')
      const signal = AbortSignal.timeout(10000)
      if (Date.now() - lastSuccess > 6000) {
        await api.pendingBackground(signal)
        lastSuccess = Date.now()
      }
      return { enabled: true, price: await price(model, signal) }
    },
  }
}
