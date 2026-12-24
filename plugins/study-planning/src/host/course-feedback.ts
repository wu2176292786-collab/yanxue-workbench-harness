const time = (v: unknown) => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)
const people = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1000000
const minutes = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1440

// 只允许有界的结构化事实进入模型，不回显服务端自由文本或人工凭据。
export function courseFeedback(checks: unknown) {
  const notes: string[] = []
  for (const row of Array.isArray(checks) ? checks : []) {
    const { code, day, startAt, endAt, previousStartAt, previousEndAt, available, required } = row?.expert ?? {}
    if (!Number.isInteger(day) || day < 1 || day > 60 || !time(startAt) || !time(endAt)) continue
    const when = `第 ${day} 天 ${startAt}–${endAt}`
    const entry = people(required) ? `${when} 同时入场 ${required} 人` : `${when} 入场人数待核实`
    if (code === 'capacity_pending') notes.push(`${entry}，容量待核实，请用户补充接待依据。`)
    if (code === 'capacity_short' && people(required) && people(available))
      notes.push(`${entry}，容量不足，仅能接待 ${available} 人，请调整场馆或请用户核实分组轮转。`)
    if (code === 'venue_pending') notes.push(`${when} 场馆档期待核实，请用户联系场馆确认。`)
    if (code === 'venue_unavailable') notes.push(`${when} 场馆档期不可用，请调整时间或地点。`)
    if (code === 'overlap' && time(previousStartAt) && time(previousEndAt))
      notes.push(`${previousStartAt}–${previousEndAt} 与${when} 时间重叠，请错开安排。`)
    if (code === 'invalid') notes.push(`${when} 起止时间无效，请调整。`)
    if (code === 'outside') notes.push(`${when} 超出活动天数，请核对日期。`)
    if (time(previousEndAt) && minutes(available)) {
      const leg = `第 ${day} 天 ${previousEndAt}–${startAt} 转场可用 ${available} 分钟`
      if (code === 'transfer_short' && minutes(required)) notes.push(`${leg}，已核实需 ${required} 分钟，请调整安排。`)
      if (code === 'transfer_pending') notes.push(`${leg}，车程待核实，请用户补充依据后再正式交付。`)
    }
  }
  return notes
}
