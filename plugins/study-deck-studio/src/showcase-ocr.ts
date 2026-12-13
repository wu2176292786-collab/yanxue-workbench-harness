import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { compareShowcaseAmounts, type ObservedAmount } from './showcase-review.ts'

import { checkPage } from './showcase-checks.ts'

const run = promisify(execFile)
type Line = { text: string; confidence: number; box?: {x:number;y:number;w:number;h:number} }

/** Restrict to exact, single-line labeled amounts. Do not guess OCR cell pairing. */
export function amountsFromOcr(lines: ReadonlyArray<Line>): ObservedAmount[] {
  return lines.flatMap(line=>{
    const normalized=line.text.normalize('NFKC').trim()
    const match=/^([^:\n]{1,70})\s*:\s*((?:¥\s*)?-?\d[\d,]*(?:\.\d{1,2})?\s*(?:元)?)$/.exec(normalized)
    if(!match||!/[¥元]/.test(match[2]))return []
    return [{label:match[1].trim(),amount:match[2],confidence:line.confidence}]
  })
}
/** Only consider row pairing when both money column headers are observed on the
 * same physical row. Ambiguous regions and segmented labels remain manual. */
export function tableAmountsFromOcr(lines: ReadonlyArray<Line>): ObservedAmount[] {
  const bounded = lines.filter((l): l is Line & {box:NonNullable<Line['box']>} => !!l.box &&
    [l.box.x,l.box.y,l.box.w,l.box.h].every(n=>Number.isFinite(n)&&n>=0&&n<=1) &&
    l.box.w>0 && l.box.h>0 && l.box.x+l.box.w<=1.001 && l.box.y+l.box.h<=1.001)
  const clean=(s:string)=>s.normalize('NFKC').replace(/\s/g,'')
  const center=(l:(typeof bounded)[number])=>[l.box.x+l.box.w/2,l.box.y+l.box.h/2] as const
  const col=(r:RegExp)=>bounded.filter(l=>r.test(clean(l.text)))
  const unit=col(/^单价(?:\(元\))?$/), subtotal=col(/^小计(?:\(元\))?$/)
  const label=col(/^(?:成本)?项目$/), count=col(/^数量$/)
  if([unit,subtotal,label,count].some(c=>c.length!==1))return []
  const [ux,uy]=center(unit[0]),[sx,sy]=center(subtotal[0]),[lx,ly]=center(label[0]),[cx,cy]=center(count[0])
  if(!(lx<cx&&cx<ux&&ux<sx) || [sy,ly,cy].some(y=>Math.abs(y-uy)>0.025))return []
  const result:ObservedAmount[]=[]
  for(const row of bounded.filter(x=>center(x)[0]<(lx+cx)/2&&center(x)[1]<uy-0.015)){
    if(!/^[\p{L}]{1,32}$/u.test(clean(row.text)))continue
    const y=center(row)[1], split=(ux+sx)/2
    for(const {title,min,max} of [{title:'单价',min:(cx+ux)/2,max:split},{title:'小计',min:split,max:1}]){
      const values=bounded.filter(v=>{
        const [vx,vy]=center(v)
        return Math.abs(vy-y)<=0.022&&vx>=min&&vx<max&&/^(?:¥)?-?\d[\d,]*(?:\.\d{1,2})?(?:元)?$/.test(clean(v.text))
      })
      if(values.length!==1)continue
      const isTotal=clean(row.text)==='合计'
      if(isTotal&&title==='单价')continue
      result.push({label:isTotal?'合计':`${row.text} · ${title}`,amount:clean(values[0].text),
        confidence:Math.min(row.confidence,values[0].confidence,unit[0].confidence,subtotal[0].confidence,label[0].confidence,count[0].confidence)})
    }
  }
  return result
}

/** Explicit local executable owned by the operator; no shell or vendor service. */
export function createLocalShowcaseOcr(executable: string) {
  if(!isAbsolute(executable))throw Error('请选择可信的本地 OCR 程序绝对路径。')
  return async (png:Uint8Array, expected:readonly string[], protectedText:readonly string[]=[])=>{
    const d=await mkdtemp(join(tmpdir(),'yx-ppt-ocr-'))
    try{
      const source=join(d,'candidate.png')
      await writeFile(source,png,{mode:0o600})
      const {stdout}=await run(executable,[source],{timeout:20_000,maxBuffer:256_000,cwd:d,
        env:{PATH:'/usr/bin:/bin',HOME:d,TMPDIR:d,LANG:'en_US.UTF-8'}})
      const output:unknown=JSON.parse(stdout)
      if(!Array.isArray(output)||output.length>400||output.some(row=>!row||typeof row.text!=='string'||row.text.length>300||
        typeof row.confidence!=='number'||!Number.isFinite(row.confidence)||row.confidence<0||row.confidence>1)) {
        throw Error('本地文字识别返回结果无效。')
      }
      const lines=output as Line[]
      const {state,findings}=compareShowcaseAmounts(expected,[...amountsFromOcr(lines),...tableAmountsFromOcr(lines)])
      return {state,findings:findings.filter(s=>!s.startsWith('未找到可自动比对的标记金额')),checks:checkPage(expected,lines,protectedText)}
    }finally{await rm(d,{recursive:true,force:true})}
  }
}
