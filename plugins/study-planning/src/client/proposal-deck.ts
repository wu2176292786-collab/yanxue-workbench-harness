// Shared with the deck host at build time; no server code or network dependency.
export { LIVE_SHOWCASE_PAGE_LIMIT, SCHOOL_PAGE_GUIDE } from '../../../study-deck-studio/src/showcase-policy.ts'
import { pageLimitMessage, SCHOOL_PAGE_GUIDE } from '../../../study-deck-studio/src/showcase-policy.ts'

export function proposalDeckRequest(project: string, revision: number, edition: 'full' | 'brief') {
  const intent = edition === 'brief'
    ? '另做校方汇报精简版，从方案提炼目标、课程、评价、安全与校方核对事项。' + SCHOOL_PAGE_GUIDE + '。不要改写方案，不要换成含成本的全稿。校方汇报不是学生或教师手册：不得调用 study_generate_deck 或 study_generate_handbook_deck 冒充校方汇报；不能用精简版工具就停止，不登记替代品。'
    : '制作内部方案全稿，保留完整方案。'
  return `请从策划工作台读取此项目第 ${revision} 版数据，版本不一致先停止。${intent}` +
    `请使用 study_generate_proposal_deck，参数 ${JSON.stringify({ projectId:project, expectedRevision:revision, edition, layout:'landscape_16_9' })}。` +
    '制作可编辑 PPT，不生图、不覆盖旧文件。成功后用 study_planning_record_artifact 登记方案成果（type=proposal），用实际返回的标题、下载地址和 inputRevision。' +
    '请告知页数和注意事项，提醒我到「研学方案」顶部下载可编辑稿；美化由我看过预计积分后自行点击，不替我启动。工具不支持指定版本或制作失败时，请如实说明，不要登记。'
}

export function showcaseConflict(raw: unknown) {
  const body = raw as { code?: unknown; message?: unknown; pageCount?: number; limit?: number } | null
  if (body?.code === 'showcase_page_limit' && Number.isSafeInteger(body.pageCount) &&
      Number.isSafeInteger(body.limit) && body.limit! > 0 && body.pageCount! > body.limit!) {
    return pageLimitMessage(body.pageCount!, body.limit!)
  }
  if (body?.code === 'source_changed') return '文稿已经更新，请刷新展播。'
  if (body?.code === 'stale_artifact') return '这份成果不适用或策划已过期，请先核对方案，再生成新稿。'
  if (body?.code === 'bad_source_aspect') return '放映版需要横版 16:9，请另做横版文稿。'
  // Older hosts may provide just an operator-facing message, never assume every conflict means stale.
  return typeof body?.message === 'string' && body.message.trim() && body.message.length <= 250
    ? body.message : '暂时无法制作放映版，请核对文稿格式和页数。原稿仍可下载。'
}
