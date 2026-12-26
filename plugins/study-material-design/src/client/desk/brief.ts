type Field = 'name' | 'school' | 'audience' | 'activityDate' | 'headcount' | 'adults' | 'theme' | 'location' | 'courses' | 'scene'
export interface Brief {
  fields: Record<Field, {
    label: string; value: string; confirmed: boolean; conflict: boolean
    sources: Array<{ source: string; value: string; updatedAt: number; confirmed: boolean }>
  }>
  version: string
  team: { name: string; brandColor: string | null; updatedAt: number } | null
  items: Array<{ id: string; name: string; quantity: number | null; reason: string; basis: string }>
  materialNames: Record<string, string>
}

// 业务手册快照的项目相关摘录。版本与编号均可在 study-ontology/src/snapshot.json 复核。
export const reference = [
  ['Project', '研学项目', '项目及策划资料', '已实现', 'OBJ-008 · 04-E0003'],
  ['R_STUDENT_PRIVACY', '学生信息最小必要', '参与者及成果 · 胸牌只做母版', '已实现', 'RULE-020 · 10-E0012'],
  ['StaffAssignment', '服务人员配置', '项目团队岗位，不能据此补全成人数', '规划中', 'OBJ-014 · 10-E0007'],
  ['HistoricalPlan', '历史方案文档', '历史资料，不能代替本项目事实', '外部', 'zhiku.ts · extractPlanFacts'],
] as const

export const suggestionText = (text:string) => text.replace(' · 设计台规格 Q7 建议','').replace('设计台规格 Q7 建议','建议')
