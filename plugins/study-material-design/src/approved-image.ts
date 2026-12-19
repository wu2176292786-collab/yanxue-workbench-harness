import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { StudyApi, BackgroundJob, StudioDispatchResult } from './study-api.ts'

// Both entry points use the same tool and the same authoritative one-shot dispatch.
export async function executeApproved(
  api: StudyApi,
  tools: Pick<Context['tools'], 'get'>,
  projectId: string,
  rowId: string,
  exec: any,
  bg?: { job: BackgroundJob; checkPrice(): Promise<void>; claimed(claim: StudioDispatchResult): void }
) {
  const workspace = exec.agent?.session?.header?.cwd
  if (typeof workspace !== 'string' || !workspace.trim())
    throw new Error('没有可用的会话工作区，不能安全执行付费生图。')

  // 先看清单：未批准、已派发或内容失效都在领取派单前失败，不消耗这次批准。
  const sheet = await api.sheet(projectId, exec.signal)
  const item = sheet.items.find((row) => row.rowId === rowId)
  if (!item) throw new Error('找不到这一行物料，请重新读取物料清单。')
  if (!item.run) throw new Error('这一行不在用户批准的生成批次里。请用户在图像工作台勾选并点「交给助手生成」。')
  if (item.run.claimed)
    throw new Error('这一行已经派发过一次。不要重复生成，避免重复扣费；请先核对会话里是否已经出图。')
  if (!item.run.valid) throw new Error('这一行在用户批准后改过，批准已失效。请用户重新批准。')
  if (
    bg
      ? !item.run.background || item.run.id !== bg.job.runId || item.run.background.state !== 'queued'
      : !!item.run.background
  )
    throw new Error('此行由后台任务管理，请刷新清单，不要重复派发')
  const inputs = item.run.inputs
  if (!inputs) throw new Error('这份批准来自旧版流程，缺少执行上下文。请用户重新批准。')

  // 消费前先把执行环境准备好：目标工具不存在、主视觉读不到或类型不对，都不能浪费这次批准。
  const needsHero = inputs.useHero === true
  const toolName = needsHero ? 'edit_image' : 'generate_image'
  const definition = tools.get(toolName, bg ? undefined : exec.agent)
  if (!definition?.execute) {
    throw new Error(`宿主没有 ${toolName} 工具，不能执行这张物料。派单尚未领取，请安装/启用生图插件后再试。`)
  }
  const expected = { runId: item.run.id, ...(bg ? { unitPrice: bg.job.price } : {}) }
  const preflight = bg
    ? await api.sheetDispatch(projectId, rowId, exec.signal, { ...expected, preview: true })
    : null
  let sourcePath: string | undefined
  if (needsHero) {
    if (!inputs.heroAssetId) throw new Error('这份批准要求参考项目主视觉，但没有记录主视觉素材。请用户重新批准。')
    if (!/^a_[a-zA-Z0-9-]+$/.test(inputs.heroAssetId)) throw new Error('主视觉素材编号无效')
    const listed = bg ? null : await api.listAssets(200, exec.signal)
    const asset = listed ? listed.assets.find((entry) => entry.id === inputs.heroAssetId) : preflight?.hero
    if (!asset?.url) throw new Error('这份批准要求参考的项目主视觉已经不存在。请用户重新设置主视觉并重新批准。')
    const response = await api.file(asset.url, exec.signal)
    if (!response.ok)
      throw new Error(`读取项目主视觉失败（${response.status}）。派单尚未领取，请确认素材文件后重试。`)
    const bytes = Buffer.from(await response.arrayBuffer())
    const png = bytes.length >= 8 && bytes[0] === 0x89 && bytes.subarray(1, 4).toString('latin1') === 'PNG'
    const jpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    if (!png && !jpeg)
      throw new Error('项目主视觉不是 PNG/JPEG 图片，不能作为生图参考。请用户重新设置主视觉并重新批准。')
    const dir = join(workspace, '.study-assets')
    await mkdir(dir, { recursive: true })
    sourcePath = join(dir, `${inputs.heroAssetId}${jpeg ? '.jpg' : '.png'}`)
    await writeFile(sourcePath, bytes)
  }

  const preview = preflight ?? (await api.sheetDispatch(projectId, rowId, exec.signal, expected))
  if (preview.model !== inputs.model)
    throw new Error('派单模型和批准时不一致，已停止。不要重试；请用户重新批准后核对。')
  if ((preview.hero?.assetId ?? null) !== (needsHero ? inputs.heroAssetId : null)) {
    throw new Error('派单引用的项目主视觉和批准时不一致，已停止。不要重试；请用户重新批准后核对。')
  }
  const toolArgs: Record<string, unknown> = sourcePath
    ? {
        prompt: preview.imageGenArgs.prompt,
        source_path: sourcePath,
        aspect_ratio: preview.imageGenArgs.aspect_ratio,
        model: preview.model,
      }
    : {
        prompt: preview.imageGenArgs.prompt,
        aspect_ratio: preview.imageGenArgs.aspect_ratio,
        model: preview.model,
      }
  if (definition.parameters) {
    const violations = validateJsonSchemaValue(definition.parameters as never, toolArgs, '')
    if (violations.length > 0) {
      throw new Error(
        `宿主 ${toolName} 工具不接受派单参数（${violations
          .slice(0, 2)
          .join('；')}）。不要重试本工具；请用户核对后重新批准。`
      )
    }
  }
  if (bg) {
    if (preview.runId !== bg.job.runId || preview.model !== bg.job.model) throw new Error('派单已变更')
    await bg.checkPrice()
    exec.signal.throwIfAborted()
    const claim = await api.sheetDispatch(projectId, rowId, exec.signal, {
      ...expected,
      generationKey: preview.generationKey,
    })
    bg.claimed(claim)
    if (
      claim.generationKey !== preview.generationKey ||
      claim.runId !== preview.runId ||
      claim.model !== preview.model ||
      claim.hero?.assetId !== preview.hero?.assetId ||
      claim.imageGenArgs.prompt !== preview.imageGenArgs.prompt ||
      claim.imageGenArgs.aspect_ratio !== preview.imageGenArgs.aspect_ratio
    )
      throw new Error('派单与预检不一致')
    exec.signal.throwIfAborted()
  }
  // 直接调用 definition.execute 而不是 ctx.tools.execute 是有意的：
  // 宿主共享 pipeline 的批量结果只面向模型的 content block，拿不到 savedTo/attachmentId
  // 这些结构化结果；而 defineTool 包装本身已经带同样的参数校验。
  try {
    const generated = (await definition.execute(toolArgs, exec)) as Record<string, any>
    return {
      ok: true,
      rowId,
      runId: preview.runId,
      generationKey: preview.generationKey,
      model: preview.model,
      prompt: preview.prompt,
      imageGenArgs: preview.imageGenArgs,
      heroAssetId: preview.hero?.assetId ?? null,
      result: generated,
      savedTo: typeof generated?.savedTo === 'string' ? generated.savedTo : null,
      attachmentId: generated?.attachmentId ?? generated?.attachment?.attachmentId ?? null,
    } as any
  } catch (error) {
    if (bg) throw error
    throw new Error(
      `已领取派单，但生图提交失败：${
        (error as Error).message
      }。不要重试本工具，避免重复扣费；请先核对会话历史和图像工作台，确认没有出图后请用户重新批准。`
    )
  }
}
