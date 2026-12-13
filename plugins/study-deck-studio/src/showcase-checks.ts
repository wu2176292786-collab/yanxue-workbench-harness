/** Evidence, not authorization. No positive result here can sign off a slide. */
export type PageCheck = {
  kind: 'date' | 'people' | 'safety' | 'amount' | 'text'
  status: 'changed' | 'uncertain' | 'matched' | 'protected'
  expected: string
  observed?: string
}
type Line = { text: string; confidence: number }
const normalize = (s:string) => s.normalize('NFKC').replace(/\s/g,'').replace(/[–—−]/g,'-').replace(/[•·]/g,'·')
const fields = {
  date: /(?:\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}|\d{1,2}月\d{1,2}[日号]?|\d{1,2}:\d{2}|\d{1,2}点(?:\d{1,2}分)?|星期[一二三四五六日天]|周[一二三四五六日天]|出行日期|活动日期)/,
  people: /(?:[\d,]+|[零一二两三四五六七八九十百千]+)(?:人(?!民)|名|位|组[×xX])|(?:人数|学生|教师|老师|带队|随队)[:共约]?\d+/,
  safety: /安全|应急|医疗|急救|风险|撤离|疏散|避险|落水|防护|防滑|防晒|防暑|防跌|过敏|走失|危险|雨天|雷雨|恶劣天气|禁止|严禁|不得|不可|不准|不采摘|不触摸|远离|救生|警戒|清点|点名|溅洒|预案/,
  amount: /(?:¥-?[\d,]+|[\d,.]+元)/,
}
type Field = keyof typeof fields
export function criticalKinds(text:string) {
  const s=normalize(text)
  return (Object.keys(fields) as Field[]).filter(k=>fields[k].test(s))
}

// Align full original paragraphs with up to four consecutive OCR lines. Never
// infer a match from the presence of a number elsewhere (e.g. swapped groups).
function observations(lines:readonly Line[]) {
  const windows:{key:string; value:string; high:boolean; start:number}[]=[]
  for(let start=0;start<Math.min(400,lines.length);start++) {
    let value='',high=true
    for(const line of lines.slice(start,start+4)) {
      if (!line.text.trim() || value.length+line.text.length>300)break
      value+=line.text
      high=high&&line.confidence>=0.9&&line.confidence<=1
      windows.push({key:normalize(value),value,high,start})
    }
  }
  return windows
}

// Small bounded edit radius for the observed one/two-character substitutions,
// omitted negatives, and duplicated characters. Near matches are warnings only.
function distance(a:string,b:string,limit:number) {
  let prev=Array.from({length:b.length+1},(_,i)=>i)
  let row=prev.slice()
  for(let i=1;i<=a.length;i++){
    row[0]=i
    let min=i
    for(let j=1;j<=b.length;j++) {
      row[j]=Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1))
      if(row[j]<min)min=row[j]
    }
    if(min>limit)return Infinity
    ;[prev,row]=[row,prev]
  }
  return prev[b.length]
}

function compare(expected:string,windows:ReturnType<typeof observations>):Pick<PageCheck,'status'|'observed'> {
  const key=normalize(expected)
  const limit=Math.min(8,Math.floor(key.length/3))
  let best=Infinity, hit:typeof windows[number]|undefined, ambiguous=false
  for(const w of windows){
    if(Math.abs(key.length-w.key.length)>limit)continue
    let score=0
    if(w.key!==key) {
      if(key.length<3 || !limit)continue
      // Same field label, altered digits; also catch similar wording where
      // the number stayed the same but its context changed.
      const stem=key.replace(/\d+/g,'#')
      if(stem===w.key.replace(/\d+/g,'#')&&stem.replace(/[#,:./-]/g,'').length>0)score=1
      else {
        if(!w.key.includes(key.slice(0,3))&&!w.key.includes(key.slice(-3))&&!w.key.includes(key.slice(Math.floor(key.length/2),Math.floor(key.length/2)+3)))continue
        score=distance(key,w.key,limit)
        if(score>limit)continue
      }
    }
    if(score<best){best=score;hit=w;ambiguous=false}
    else if(score===best&&(w.start!==hit?.start||w.key!==hit.key))ambiguous=true
  }
  if(!hit||ambiguous||!hit.high)return {status:'uncertain'}
  return best===0?{status:'matched'}:{status:'changed',observed:hit.value}
}

// A changed sentence is not evidence against every field in it. Retain each
// quantity's label and order; only split when source and OCR clauses line up.
function fieldEvidence(kind:Field,expected:string,observed:string):PageCheck {
  const split=(s:string)=>s.split(/[,，、;；。|｜·•\n]/u).map(v=>v.trim()).filter(Boolean)
  const from=split(expected),to=split(observed)
  const uncertain:PageCheck={kind,expected,status:'uncertain'}
  if(from.length!==to.length)return uncertain
  const indices=from.flatMap((part,i)=>criticalKinds(part).includes(kind)?[i]:[])
  if(!indices.length||to.some((s,i)=>criticalKinds(s).includes(kind)!==indices.includes(i)))return uncertain
  const source=indices.map(i=>from[i]).join('、')
  const diff=indices.filter(i=>normalize(from[i])!==normalize(to[i]))
  if(!diff.length)return {kind,status:'matched',expected:source}
  if(diff.some(i=>criticalKinds(from[i]).length!==1||criticalKinds(to[i]).length!==1))return uncertain
  return {kind,status:'changed',expected:source,observed:indices.map(i=>to[i]).join('、')}
}

export function checkPage(expected:readonly string[],lines:readonly Line[]=[],protectedText:readonly string[]=[]):PageCheck[] {
  const windows=observations(lines)
  const checks:PageCheck[]=[]
  const critical:string[]=[]
  const other:string[]=[]
  for(const value of new Set(expected.slice(0,400))) {
    if(!value.trim())continue
    if(criticalKinds(value).length)critical.push(value)
    else if(value.length>=5 && !value.includes('｜校方汇报'))other.push(value)
  }
  for(const text of critical.concat(other).slice(0,40)) {
    const kinds:PageCheck['kind'][]=criticalKinds(text)
    const result:Pick<PageCheck,'status'|'observed'>=text.length>300?{status:'uncertain'}:
      protectedText.includes(text)?{status:'protected'}:compare(text,windows)
    // No OCR for ordinary copy: one manual reminder, not a wall of paragraphs.
    if(!kinds.length && result.status!=='changed')continue
    if(!kinds.length)kinds.push('text')
    for(const kind of kinds){
      if(kinds.length>1&&kind!=='text'&&result.status==='changed'&&result.observed)
        checks.push(fieldEvidence(kind,text,result.observed))
      else checks.push({kind,expected:text.slice(0,300),...result})
    }
  }
  if(!checks.length||critical.length>40||expected.length>400||(!windows.length&&checks.every(c=>c.status==='protected'))) {
    checks.unshift({kind:'text',status:'uncertain',expected:''})
  }
  return checks.sort((a,b)=>Number(b.status==='changed')-Number(a.status==='changed')).slice(0,40)
}

export function manualReview(expected:readonly string[],protectedText:readonly string[]=[]) {
  return {state:'needs-review' as const, findings:['本页未完成文字识别，请对照原页核对文字和版式。'],
    checks:checkPage(expected,[],protectedText)}
}
