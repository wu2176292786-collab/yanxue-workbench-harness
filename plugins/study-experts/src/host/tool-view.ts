// Narrow only the model-facing copy. The original schema and execution policy
// still validate every call, including calls invented by a model.
type Schema = {properties?:Record<string,Schema>; items?:Schema; enum?:string[]; description?:string; required?:string[]}
export interface ModelTool {name:string; description?:string; parameters?:Schema}

export function expertTool(tool:ModelTool):ModelTool {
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
