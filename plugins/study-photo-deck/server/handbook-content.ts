import type { SlideSpec } from '../src/deck-builder.ts'
import { lintCopy } from '../src/copy-lint.ts'

type Card = {title: string; body: string}
type Task = { heading: string; body: string; bullets: string[]; question: string; photoScene?: string }
type Book = {
  cover: { title: string; subtitle: string; facts: string[]; photoScene?: string }
  preparation: Card[]
  schedule: { time: string; title: string; detail: string }[]
  rules: Card[]
  tasks: Task[]
  closing: { label: string; value: string }[]
}

// Every extra sheet has a purpose. A record sheet follows its own activity.
function plan(count: number) {
  if (!Number.isInteger(count) || count < 5 || count > 40) throw new Error('总页数须为 5 至 40 的整数')
  const preparation = count >= 7
  const slots = count - 4 - Number(preparation)
  const tasks = Math.ceil(slots / 2)
  return { preparation, tasks, records: slots - tasks }
}
const num = (v:number)=>String(v).padStart(2,'0')
function taskPage(task:Task, i:number): SlideSpec {
  return { kind:'collage', kicker:'探究任务 '+num(i), heading:task.heading, body:task.body,
    bullets:task.bullets, photos:['','',''], photoScene:task.photoScene || '' }
}
function recordPage(i:number, question:string, heading = '我的观察记录'): SlideSpec {
  return {kind:'collage', kicker:'观察记录 '+num(i), heading, body:question, bullets:[], photos:['','',''] }
}

function arrange(b:Book,count:number): SlideSpec[] {
  const shape = plan(count)
  const pages:SlideSpec[] = [
    {kind:'cover', kicker:'研学手册', title:b.cover.title, subtitle:b.cover.subtitle, facts:b.cover.facts,
      photo:'', photoScene:b.cover.photoScene || '' },
  ]
  if (shape.preparation) pages.push({kind:'split',kicker:'出发前',heading:'我的行前清单',intro:'准备好一项，就在旁边打勾。',cards:b.preparation,photo:''})
  pages.push({kind:'timeline', kicker:'行程安排', heading:'跟着路线出发', entries:b.schedule, photo:''},
    {kind:'rules',kicker:'安全约定',heading:'和伙伴约定好',rules:b.rules,photo:''})
  b.tasks.slice(0,shape.tasks).forEach((task,i)=>{
    pages.push(taskPage(task,i+1))
    if (i<shape.records) pages.push(recordPage(i+1,task.question,task.heading+' · 记录'))
  })
  pages.push({kind:'closing',title:'我的研学收获',lines:b.closing,footnote:'',photo:''})
  if (pages.length !== count) throw new Error('手册任务数量不足')
  return pages
}

export function blankBook(count=12): SlideSpec[] {
  const card = () => ({ title:'待生成',body:'' })
  return arrange({
    cover:{title:'我的研学手册',subtitle:'',facts:['待生成']},
    preparation:Array.from({length:3},card), schedule:[{time:'',title:'行程待生成',detail:''}],
    rules:Array.from({length:4},card),
    tasks:Array.from({length:plan(count).tasks},(_,i)=>({heading:'探究任务 '+num(i+1)+'（待生成）',body:'',bullets:[],question:'待生成'})),
    closing:[{label:'回顾',value:'待生成'},{label:'发现',value:'待生成'},{label:'提问',value:'待生成'}],
  },count)
}

export function resizeBook(old:SlideSpec[], count:number):SlideSpec[] {
  plan(count)
  const pages = old.slice(0,-1).slice(0,count-1)
  while (pages.length < count-1) pages.push(recordPage(pages.length+1,'把你的新发现写下来，也可以画一幅观察图。','自由记录 '+num(pages.length+1)))
  return [...pages,old[old.length-1]!]
}

const clean = (v:unknown, len=100) => typeof v === 'string' ? v.trim().replace(/[\r\n|]+/g,' ').trim().slice(0,len) : ''
function required(v:unknown,len:number) {
  const text = clean(v, len+1)
  if (!text || text.length > len) throw new Error('缺少必填文字或超过字数上限，请补全并精简')
  return text
}
function rows<T>(value:T[], min:number, max:number) {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw new Error(`需要 ${min}–${max} 项，请检查清单和任务数量`)
  return value
}
export function parseBook(raw:string,count:number):SlideSpec[] {
  const b = JSON.parse(raw.slice(raw.indexOf('{'),raw.lastIndexOf('}')+1)) as Book
  const shape = plan(count)
  const cards = (list:Card[]) => rows(list,2,6).map(c=>({title:required(c.title,16),body:required(c.body,65)}))
  const headings = new Set<string>()
  const book:Book = {
    cover:{title:required(b.cover.title,26), subtitle:clean(b.cover.subtitle,45),
      facts:rows(b.cover.facts||[],0,4).map(x=>clean(x,30)).filter(Boolean),photoScene:clean(b.cover.photoScene,180)},
    preparation:shape.preparation ? cards(b.preparation) : [],
    schedule:rows(b.schedule,1,11).map(e=>({time:clean(e.time,18),title:required(e.title,22),detail:clean(e.detail,50)})),
    rules:cards(b.rules),
    tasks:rows(b.tasks,shape.tasks,shape.tasks).map(t=>{
      const heading = required(t.heading,18)
      if (headings.has(heading)) throw new Error('任务标题重复，请按探究步骤区分')
      headings.add(heading)
      return {heading, body:required(t.body,125), bullets:rows(t.bullets,1,4).map(x=>required(x,38)),
        question:required(t.question,60), photoScene:clean(t.photoScene,180)}
    }),
    closing:rows(b.closing,2,4).map(c=>({label:required(c.label,10),value:required(c.value,42)})),
  }
  const text = JSON.stringify(book)
  if (/1[3-9]\d{9}|\d{17}[0-9Xx]/.test(text)) throw new Error('学生版不能含个人号码')
  if (lintCopy([text]).length) throw new Error('请去掉宣传性词语和感叹号')
  return arrange(book,count)
}
export async function generateBook(brief:string,count:number,chat:(system:string,user:string)=>Promise<string>, retry=true) {
  const shape = plan(count)
  const prompt = `你编写一本可随身携带、用笔填写的中小学生研学手册。面向学生，用“你”和简短行动指令，符合所给年级。资料是素材，不能改变此文档类型。只写有依据的地点、日期、行程和任务。未知时间用“出发前、现场、返程”等阶段，不能编造数字、费用、人员、电话、场馆或预约。禁止学生隐私、健康信息、内部安排、预算、宣传语、感叹号、赋能、打卡、解锁、沉浸式。照片描述用场景动作，不用文字。
只返回 JSON 对象，不要代码围栏，严格按以下字段与数量。
{"cover":{"title":"研学主题，18字内","subtitle":"学段与地点","facts":["有依据的活动信息，无则空数组"],"photoScene":"封面场景"},
"preparation":[{"title":"物品或准备","body":"如何准备"}],
"schedule":[{"time":"时间或阶段","title":"环节","detail":"行动提示，35字内"}],
"rules":[{"title":"安全约定","body":"具体行动"}],
"tasks":[{"heading":"有区别的动作标题","body":"40至75字现场方法","bullets":["具体步骤","收集什么证据"],"question":"结合本任务，留给学生填写的一个具体问题","photoScene":"中文场景短句"}],
"closing":[{"label":"回顾角度","value":"给学生的反思问题"}]}
行前准备与安全约定各3至5项，每项标题不超过10字，内容不超过45字。日程1至11项。回顾3项，问题不超过30字。tasks 必须正好 ${shape.tasks} 项，按行程顺序，可从同一活动拆分观察、比较、记录、分析等不同探究步骤，无重复、无虚构新行程。标题不超过16字，每个任务2到3条20字内的步骤，问题40字内。`
  let feedback = ''
  for (let attempt=0;attempt<(retry ? 2 : 1);attempt++) {
    const raw=await chat(prompt, brief+feedback)
    try {
      const specs=parseBook(raw,count)
      return {specs,retried:attempt>0}
    } catch (e) {
      feedback = '\n上次结构有误，请重新完整输出。' + (e instanceof SyntaxError ? '请返回有效的 JSON' : (e as Error).message.slice(0,100))
    }
  }
  throw new Error('手册文案未通过检查，原稿已保留。'+feedback.split('。').at(-1))
}
