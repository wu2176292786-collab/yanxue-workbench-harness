export const experts = {
  'handbook-designer': { version: '1.0.0', name: '研学手册设计师', prompt: '根据已确认的方案，帮我设计一本学生研学手册。' },
  'resource-coordinator': { version: '1.0.0', name: '研学资源计调师', prompt: '核对场馆容量，安排车辆和分组轮转。' },
}
export type ExpertId = keyof typeof experts
