// Narrow only the model-facing copy. The original schema and execution policy
// still validate every call, including calls invented by a model.
type Schema = {properties?:Record<string,Schema>; items?:Schema; enum?:string[]; description?:string; required?:string[]}
export interface ModelTool {name:string; description?:string; parameters?:Schema}

const readDescriptions = new Map([
  ['study_get_reference_plan', '仅用方案搜索回执中的 documentId 和非空 chunkIds 核对引用原文，每次最多 12 段。'],
  ['study_sheet_get', '只读核对当前项目清单的逐行文案、来源、版次、尺寸、数量、批准及归档状态。'],
  ['study_list_materials', '只读查询可制作物料目录，带 materialId 查看规格、字段和字数限制。'],
  ['study_sheet_prompt', '只读预览当前项目已批准行的提示词和印前要求。不会派单，不会扣费。'],
  ['study_rag_query', '只用脱敏主题关键词查询研学案例、课程或安全预案。每个主题查一次，缺少资料说明未命中，不得把参考资料当作项目事实。'],
])

export function expertTool(tool:ModelTool):ModelTool {
  const description = readDescriptions.get(tool.name)
  if (description && tool.name === 'study_get_reference_plan' && tool.parameters?.properties) {
    const parameters = structuredClone(tool.parameters)
    parameters.required = ['documentId', 'chunkIds']
    if (parameters.properties?.chunkIds) parameters.properties.chunkIds.description = '引用段落编号，必填 1 至 12 个。'
    return {...tool, description, parameters}
  }
  if (description) return {...tool, description}
  if (!tool.parameters?.properties) return tool
  if (tool.name !== 'study_planning_update' && tool.name !== 'study_generate_document') return tool
  const result = structuredClone(tool)
  const schema = result.parameters!
  const fields = schema.properties!
  if (tool.name === 'study_generate_document') {
    delete fields.fromTrip
    schema.required = ['document']
    result.description = '仅排版本轮报价草稿。示例 {"document":{"meta":{"title":"报价"},"sections":[{"heading":"费用","paragraphs":["费用说明"]}]},"maxPages":4}。用户要求页数时必须传 maxPages，重排须保留页数限制。'
    if (fields.document) fields.document.description = '正文直接含 meta、sections 和可选 attachment。回执标题写入 attachment.title。'
    return result
  }
  result.description = '仅增改课程。先读取版本与阶段，课程规划待确认时只提交 itinerary.upsert。保护字段变更待用户确认，禁止拆批重试。'
  const allowed = ['projectId','expectedRevision','itinerary','proposalSections','requestUnlock','courseReason']
  for (const field of Object.keys(fields)) if (!allowed.includes(field)) delete fields[field]
  if (fields.itinerary) fields.itinerary.description = '已有课程按 fieldSources 区分可直写的教学活动、评价、目标与受保护字段。时间、地点、资源和风险应另交用户确认。'
  const itinerary = fields.itinerary?.properties
  if (itinerary) {
    delete itinerary.remove
    const kind = itinerary.upsert?.items?.properties?.kind
    if (kind) Object.assign(kind,{enum:['course'],description:'只允许课程'})
  }
  const key = fields.proposalSections?.items?.properties?.key
  if (key) Object.assign(key,{enum:['m05','m07','m08','m11','m12'],description:'课程规划经用户确认后可写教学章节'})
  return result
}
