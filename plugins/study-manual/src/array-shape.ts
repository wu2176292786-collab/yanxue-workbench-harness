/** 仅在契约指定的数组位置解开 XML 列表；不遍历任意 JSON 的 item 键。 */
type Shape = null | readonly [Shape] | { readonly [key: string]: Shape }
const strings = [null] as const
const tables: Shape = [{ rows: [[null]], column_widths_cm: strings }]
export const documentShape: Shape = {
  sections: [{ paragraphs: strings, lists: [{ items: strings }], tables }], signoff: strings,
  attachment: { paragraphs: strings, signatureLines: strings, tables },
}
export const manualShape: Shape = {
  intro: { overview: strings, objectives: { knowledge: strings, process: strings, attitude: strings } },
  destinations: [{ highlights: strings, education: strings }], schedule: [{ rows: [null] }],
  daily: [{ segments: [null], taskIds: strings, evening: { questions: strings } }],
  tasks: [{ steps: strings, rubric: [null] }],
  safety: { principles: strings, rules: strings, lost: strings, emergency: { contacts: [null], procedure: strings } },
  packing: { required: strings, optional: strings, forbidden: strings },
  evaluation: { selfCheck: [{ levels: strings }], reflection: { questions: strings }, groupReport: { questions: strings } },
  appendix: { notes: strings, disclaimers: strings },
}

export function normalizeArrays(value: unknown, shape: Shape): unknown {
  if (!shape || value == null) return value
  const object = typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  if (Array.isArray(shape)) {
    if (!object && !Array.isArray(value)) return value
    // selfCheck 的单条记录也允许只有 item 字段，字符串内容本身即为评价项。
    const content = object && Object.keys(object).length === 1 && Object.hasOwn(object, 'item') ? object.item : value
    const items = Array.isArray(content) ? content : [content]
    return items.map(item => normalizeArrays(item, shape[0]))
  }
  if (!object) return value
  const result = { ...object }
  for (const [key, child] of Object.entries(shape)) {
    if (Object.hasOwn(object, key)) result[key] = normalizeArrays(object[key], child)
  }
  return result
}
