import {permitted} from './desk-consult.ts'

// Model output is data only. Never accept IDs, prices, approvals, URLs or executable commands.
const specs=[
  'notes 需求摘要、background 课程背景、teachers 明确带队教师人数的数字字符串、departure 出发地、transportPref 交通偏好（无依据必须省略）',
  'title 课程名、objective 目标、activity 教学活动、assessment 学习评价、startAt 和 endAt 仅明确的 HH:MM',
  'name 资源名称、capacity 容量需求、note 调度说明',
  'name 单个待询价项、unit 单位、note 询价说明，不得估价',
  'tasks 可直接给学生填写的探究任务（问题、操作和记录栏）、intro 学生导读',
  'name 物料名、capacity 建议用量、note 规格说明、preparation 不含内部信息的活动准备',
  'summary 风险摘要、problem 一条具体风险、fix 对应整改意见'
]
export function promptFor(i:number){
  return '另提供 draft 对象，字段为中文内容字符串，每项不超过180字，未知项省略。只允许 '+specs[i]+'。'
}
export function suggestions(i:number,value:unknown):Record<string,string>{
  if(!value||typeof value!=='object'||Array.isArray(value)||!specs[i])return {}
  const allowed:string[]=specs[i].match(/\b[a-z][A-Za-z]+\b/g)??[]
  return Object.fromEntries(Object.entries(value).filter(([k,v])=>allowed.includes(k)&&permitted(v,300)&&v.trim()&&
    (!k.endsWith('At')||/^([01]\d|2[0-3]):[0-5]\d$/.test(v))).map(([k,v])=>[k,v.trim()]))
}
