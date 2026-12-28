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
function keys(i:number):string[]{return specs[i]?.match(/\b[a-z][A-Za-z]+\b/g)??[]}
export function promptFor(i:number){
  const draft=Object.fromEntries(keys(i).map(key=>[key,'']))
  const key=['direction','stations','groups','','pages'][i]
  const pass=key?{[key]:key==='direction'?'':null}:{}
  return '仅写一份最简草稿，不展开多套方案或整册。draft 必须是一个对象，结构为 '+JSON.stringify({reply:'',draft,...pass})+'。draft 中各值使用简短的中文字符串。'+specs[i]+'。未知留空。'
}
export function suggestions(i:number,value:unknown):Record<string,string>{
  if(!value||typeof value!=='object'||Array.isArray(value)||!specs[i])return {}
  const allowed=keys(i)
  return Object.fromEntries(Object.entries(value).filter(([k,v])=>allowed.includes(k)&&permitted(v,300)&&v.trim()&&
    (!k.endsWith('At')||/^([01]\d|2[0-3]):[0-5]\d$/.test(v))).map(([k,v])=>[k,v.trim()]))
}
