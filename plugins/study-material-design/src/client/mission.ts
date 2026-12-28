import {team,type Entry,type Room,describe} from '../team.ts'

export const missions=[
  {title:'出行需求单',action:'梳理需求',choices:['一日行程','两日行程','按项目天数'],focus:['实地观察','人文访谈','动手制作']},
  {title:'探究课程教案',action:'起草课程',choices:['小学低段','小学高段','初中','高中'],focus:['30 分钟','40 分钟','60 分钟','按行程安排']},
  {title:'现场调度单',action:'核对调度',choices:['分组轮转','车辆安排','用餐安排'],focus:['场地容量','转场时间','备用方案']},
  {title:'内部询价单',action:'核对费用',choices:['交通费','课程费','餐费'],focus:['核对计费人数','查找缺价项','检查费用口径']},
  {title:'学生探究任务页',action:'起草任务页',choices:['观察记录','小组访谈','课后反思'],focus:['图文记录','填空引导','分步任务']},
  {title:'物料制作建议',action:'核对物料',choices:['宣传海报','学生胸牌','分组旗','在册物料'],focus:['数量与用途','印刷规格','文案与版次']},
  {title:'风险整改清单',action:'排查风险',choices:['交通转场','场地活动','人员照护'],focus:['优先级','整改建议','岗位责任']}
]
export const fields:Record<string,string>={
  notes:'需求摘要',background:'课程背景',teachers:'带队教师',departure:'出发地',transportPref:'交通偏好',
  title:'课程名称',objective:'课程目标',activity:'教学活动',assessment:'学生成果',startAt:'开始',endAt:'结束',
  name:'名称',capacity:'数量或容量',note:'说明',unit:'计费单位',tasks:'学生任务',intro:'导读',preparation:'活动准备',
  summary:'风险摘要',problem:'问题',fix:'整改建议'
}
export function rows(entry?:Entry){
  return Object.entries(entry?.result?.draft??{}).filter(([k,v])=>Object.hasOwn(fields,k)&&typeof v==='string'&&v.trim())
}
export function latest(room:Room,role:string){
  const last=room.history.findLast(e=>e.role===role&&e.stamp===room.stamp)
  const run=room.history.findLast(e=>e.chain&&e.stamp===room.stamp)?.run
  return !run||last?.run===run?last:undefined
}
export function requestFor(i:number,choices:string[],extra:string,summary:string){
  return [team[i].job,...choices,extra.trim(),summary.trim()&&'已核对的交接摘要：'+summary.trim()].filter(Boolean).join('。')
}
// Suggest only selected educational fields for review. Never prefill full conversations or cost details.
export function relaySummary(entry:Entry){
  const keys:Record<string,string[]>={
    'planning-designer':['background'],'course-designer':['title','objective','activity','assessment'],
    'handbook-designer':['intro'],'material-designer':['name','capacity']
  }
  const parts=rows(entry).filter(([k])=>keys[entry.role]?.includes(k)).map(([k,v])=>fields[k]+'：'+v)
  return [describe(entry.result?.pass??{}),...parts].filter(Boolean).join('；')
}
export function currentRun(room:Room){
  if(room.stale||!room.goal)return []
  const first=room.history.findLastIndex(e=>e.chain&&e.role===team[0].role)
  return room.history.slice(Math.max(first,0)).filter(e=>e.chain&&e.stamp===room.stamp&&e.state==='done')
}

export const beginText='七岗协同完成本次研学草案。首岗要求：'
export function incomplete(i:number,entry:Entry){
  const expected=[['notes'],['objective','activity','assessment'],['capacity','note'],['name','note'],['tasks','intro'],['name','capacity','note'],['problem','fix']]
  return expected[i].filter(k=>!entry.result?.draft?.[k]?.trim()).map(k=>fields[k])
}
