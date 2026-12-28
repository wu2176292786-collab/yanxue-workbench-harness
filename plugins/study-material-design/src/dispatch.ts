import {team,type Entry,describe} from './team.ts'

const intents=[
  /策划|方案|路线|行程|需求|主题设计/,
  /课程|教学|教案|探究|课堂|学习目标|半天|半日|全天|时长/,
  /调度|计调|车辆|租车|大巴|排车|场地|分组|交通|用餐|转场|住宿|轮转|人数|\d+\s*(?:名学生|名老师|人(?!均))/,
  /费用|成本|报价|价格|预算|核价|单价|人均|每人.{0,6}元/,
  /手册|任务单|学习单|观察记录|学生册|教师册/,
  /物料|海报|展架|横幅|胸牌|易拉宝|条幅|旗帜|徽章|邀请函/,
  /风险|安全|应急|预案|质检|隐患|雨天|下雨|晴雨|恶劣天气|一致性|是否一致|数据冲突/
]
const stages=['requirements','curriculum','resources','','handbook','','']
export const waves=[[0],[1,2],[3],[4,5],[6]]
export function recommend(text:string,done:string[]=[]){
  const clauses=text.split(/[，。；,;\n]|但是|不过/).map(s=>s.trim())
  const negative=/(?:不用|不要|不需要|无需|暂不|跳过|不做|不含|不必)/
  const wanted=clauses.map(s=>s.split(negative)[0]).join('，')
  const omit=clauses.map(s=>s.match(/(?:不用|不要|不需要|无需|暂不|跳过|不做|不含|不必)(.*)/)?.[1]??'').join('，')
  const all=/全套|整套|七位|全流程|完整.{0,10}(?:活动|研学|方案)|从头到尾/.test(wanted)
    ||(/策划|组织|安排|设计/.test(wanted)&&/研学|冬令营|夏令营/.test(wanted)&&!/只|仅|报价/.test(wanted)&&![1,2,4,5,6].some(i=>intents[i].test(wanted.replace(/\d+\s*(?:名学生|名老师|人(?!均))/g,''))))
  const resume=/继续|剩下|剩余|下一步|接着/.test(wanted)
  return team.map((_,i)=>i).filter(i=>{
    if(intents[i].test(omit))return false
    if((all||resume)&&stages[i]&&done.includes(stages[i])&&!/重做|重新|调整|修改/.test(wanted))return false
    return all||intents[i].test(wanted)||(resume&&!intents.some(re=>re.test(wanted)))
  })
}
export function batches(ids:number[],parallel:boolean){
  const selected=waves.map(w=>w.filter(i=>ids.includes(i))).filter(w=>w.length)
  return parallel?selected:selected.flatMap(w=>w.map(i=>[i]))
}
// Carry only explicit classroom counts and per-person constraints from this
// thread. The project and quoted costs remain authoritative records.
export function scenario(entries:Entry[],goal=''){
  const values=new Map<string,string>()
  const goals=entries.filter(e=>e.state==='done').map(e=>{
    const job=team.find(t=>t.role===e.role)?.job
    return job?e.question.split('\n'+job)[0]:''
  })
  for(const q of [...goals,goal]){
    for(const m of q.matchAll(/(?<![\d.])([1-9]\d{0,3})\s*(?:名|位|个)?\s*(学生|教师|老师)|(?:学生人数|学生|教师人数|教师|人数)\s*(?:调整为|改成|改为|增加到|增至|为|到)?\s*([1-9]\d{0,3})\s*人/g)){
      const key=/老师|教师/.test(m[0])?'教师':/学生/.test(m[0])?'学生':'人数'
      if(key==='人数'||key==='学生')values.delete(key==='学生'?'人数':'学生')
      values.set(key,(m[1]||m[3])+'人')
    }
    for(const m of q.matchAll(/(?:人均|每人)\s*(?:预算|上限|降至|降低至|调整为|改为|不超过|为|至|到|≤|：|:|\s)*([1-9]\d{0,4}(?:\.\d{1,2})?)\s*元|(?<![\d.])([1-9]\d{0,4}(?:\.\d{1,2})?)\s*元\s*[/／]人/g))
      values.set('人均', (m[1]||m[2])+'元')
    for(const m of q.matchAll(/当日下雨|当天下雨|改为雨天|改成雨天|改为晴天|改回晴天|取消雨天方案/g))
      values.set('天气',/晴|取消/.test(m[0])?'晴天':'雨天')
    for(const m of q.matchAll(/(?:改为|改成|改到|移至|转为|转入|仅限|全部在|全部改在|恢复|改回)(?:全程|全部)?(室内|户外|室外)|取消户外活动/g))
      values.set('场地',m[1]==='室内'||!m[1]?'仅限室内':'户外')
  }
  return [...values].sort().map(([k,v])=>k+v).join('、')
}
export function scenarioReview(entries:Entry[],docs:Entry[]){
  const latest=scenario(entries)
  if(!latest)return ''
  const stale=docs.filter(e=>scenario(entries.slice(0,entries.indexOf(e)+1))!==latest)
    .map(e=>team.find(t=>t.role===e.role)?.name)
  return '本轮条件（未改项目资料） · '+latest+(stale.length?'。以下草稿早于调整，请复核或重做：'+stale.join('、'):'')
}
export function orderText(goal:string,entries:Entry[],i:number){
  // Pass only bounded non-sensitive coordination hints, never copy role-private free text.
  const updated=scenario(entries,goal)
  const latest=new Map(entries.filter(e=>e.state==='done').map(e=>[e.role,e]))
  const brief=Object.assign({},...[...latest.values()].filter(e=>scenario(entries.slice(0,entries.indexOf(e)+1))===updated).map(e=>e.result?.pass))
  const gap=i>0&&latest.has(team[0].role)&&!brief.direction?'探究方向待核':''
  const hint=describe(brief)
  return [goal, team[i].job,updated?'本轮假设（仅供草稿，未改项目）：'+updated+(updated.includes('仅限室内')?'，所有任务均在室内完成，不安排室外观察或步道活动。':''):'',gap,hint?'已交接的建议（待核对）'+hint:''].filter(Boolean).join('\n').slice(0,420)
}
const fields=['notes','activity','name','name','tasks','name','fix']
export function digest(entries:Entry[]){
  return entries.map(e=>{
    const i=team.findIndex(t=>t.role===e.role)
    const draft=e.result?.draft
    const principal=draft?.[fields[i]]
    const value=principal&&[principal,...([2,3,5].includes(i)?[draft?.capacity,draft?.note]:[])].filter(Boolean).join(' · ')
    const flag=e.state!=='done'?'结果待核':e.result?.pass.unpriced?'需询价':e.result?.pass.checks?'需复核':!value?'待补充':'草稿'
    return {name:team[i].name,flag,text:value||e.result?.reply||'请核对协同记录与积分流水'}
  })
}
