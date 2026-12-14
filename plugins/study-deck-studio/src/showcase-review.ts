import type { Verdict } from './showcase-jobs.ts'

export type ObservedAmount = { label: string; amount: string; confidence: number }
const labelKey = (label: string) => label.normalize('NFKC').replace(/[\s:：]/g,'')
/** Strict CNY amounts, no floats, no conversion from ambiguous units (e.g. 万). */
const minor = (value: string): bigint | null => {
  const cleaned = value.normalize('NFKC').trim()
  const match = /^(?:¥\s*)?(-?(?:\d{1,3}(?:,\d{3})+|\d+))(?:\.(\d{1,2}))?\s*(?:元)?$/.exec(cleaned)
  if (!match || match[1].length>18) return null
  const whole = BigInt(match[1].replaceAll(',',''))
  const cents = BigInt((match[2]??'').padEnd(2,'0'))
  return whole*100n+(match[1].startsWith('-')?-cents:cents)
}

/** Compare labeled rows, never a bag of numbers. The OCR adapter supplies rows and
 * confidence from the actually rendered candidate, not values copied from the source.
 * This checks supported CNY rows only; unsupported or uncertain findings stay manual.
 */
export function compareShowcaseAmounts(expected: readonly string[], rows: readonly ObservedAmount[]): Verdict {
  const map=new Map<string,{label:string; amount:bigint}[]>()
  // Native text boxes and supported native table cells emit `label: amount 元`.
  for(const line of expected){
    const m=/^([^：:\n]{1,70})[:：]\s*(.+)$/.exec(line.trim())
    if(!m || !/[¥￥元]/.test(m[2])) continue
    const amount=minor(m[2])
    if(amount===null) continue
    const key=labelKey(m[1]); const entry=map.get(key)??[]
    if(!entry.some(item=>item.amount===amount)) entry.push({label:m[1],amount})
    map.set(key,entry)
  }
  const findings:string[]=[]
  let blocked=false
  for(const [key,required] of map){
    const seen=rows.filter(row=>labelKey(row.label)===key && Number.isFinite(row.confidence) && row.confidence>=0.9 && row.confidence<=1)
    if(required.length!==1 || seen.length!==1 || minor(seen[0].amount)===null){
      findings.push(`「${required[0].label}」金额无法唯一核对，需人工确认。`)
      continue
    }
    if(minor(seen[0].amount)!==required[0].amount){
      blocked=true;findings.push(`「${required[0].label}」的金额与源稿不一致，禁止采用。`)
    }
  }
  if(!map.size) findings.push('未找到可自动比对的标记金额，仍需人工检查。')
  return {state:blocked?'blocked':'needs-review',findings}
}

/** Keep meaningful labels from native cost tables where header identifies yuan columns.
 * Unknown table templates are not guessed.
 */
export function nativeCostFacts(xml: string, decode: (s:string)=>string):string[] {
  const facts:string[]=[]
  for (const tbl of xml.matchAll(/<a:tbl>[\s\S]*?<\/a:tbl>/g)) {
    const rows=Array.from(tbl[0].matchAll(/<a:tr(?:\s[^>]*)?>[\s\S]*?<\/a:tr>/g),
      r=>Array.from(r[0].matchAll(/<a:tc(?:\s[^>]*)?>[\s\S]*?<\/a:tc>/g),
        c=>Array.from(c[0].matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g),t=>decode(t[1])).join('').trim()))
    if (!rows.length) continue
    const dense=rows[0].map(c=>c.trim()).join('|')==='项目|数量|单价|小计'
    const label=dense?0:rows[0].findIndex(c=>c==='成本项目')
    const positions=rows[0].map((c,i)=>({i,c})).filter(({c})=>dense?/^(单价|小计)$/.test(c):/^(单价|小计)[（(]元[）)]$/.test(c))
    if(label<0) continue
    for (const row of rows.slice(1)) for(const {i,c} of positions) {
      if (row[label] && row[i] && minor(row[i])!==null) {
        const key=row[label]==='合计'&&c.startsWith('小计')?'合计':`${row[label]} · ${c.slice(0,2)}`
        facts.push(`${key}：${row[i].normalize('NFKC').endsWith('元') ? row[i] : row[i]+' 元'}`)
      }
    }
  }
  return facts
}
