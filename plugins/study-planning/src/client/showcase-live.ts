// A local workbench may request a quote, never authorize paid work. A slot is
// a locator, not a proof. Spawner must own /__yx/showcase/ before proxying,
// re-check membership, instance, source, page, price and session on the click,
// and consume a private challenge. GET must never submit, reserve or charge.
export type DeckScope = { project:string; artifact:string; version:string; pageCount:number }
type Quote = { managementPath:string; model:string; maxCostMinor:number; expiresAt:number }
export const pageLabels = {
  ready:'可询价', 'awaiting-approval':'等待你核对费用', submitted:'已提交，等待结果',
  uncertain:'结果未确认，请勿重复提交', expired:'报价已过期，请重新核价',
  blocked:'暂不能制作，请核对预算或保留原页', review:'请对照原页审核', accepted:'已确认',
}
export type LivePage = {
  number:number; state:keyof typeof pageLabels; attempt:number; decisionVersion:number
  quote?:Quote; sourceSha?:string
  candidate?:{sha:string;verdict:{state:'blocked'|'needs-review';findings:string[]}}
  decision?:{picked:'source'|'candidate'}
}
export type LiveDeck = DeckScope & { mode:'live'; pages:LivePage[]; exported:boolean }

const sha = (s:unknown) => typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
const validPage = (p:LivePage,i:number) => {
  if (!p || p.number!==i+1 || !Object.hasOwn(pageLabels,p.state) || typeof p.state!=='string' ||
      !Number.isSafeInteger(p.attempt) || p.attempt<1 || p.attempt>3 ||
      !Number.isSafeInteger(p.decisionVersion) || p.decisionVersion<0) return false
  const {quote:q,candidate:c,decision:d} = p
  if (q!==undefined || p.state==='awaiting-approval') {
    if (!q || p.state!=='awaiting-approval' || typeof q.managementPath!=='string' ||
        !/^\/__yx\/showcase\/review\/[A-Za-z0-9_-]{16,128}$/.test(q.managementPath) ||
        typeof q.model!=='string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(q.model) ||
        !Number.isSafeInteger(q.maxCostMinor) || q.maxCostMinor<=0 ||
        !Number.isSafeInteger(q.expiresAt) || q.expiresAt<=0 || q.expiresAt>Math.floor(Date.now()/1000)+120) return false
  }
  if (p.sourceSha!==undefined && !sha(p.sourceSha)) return false
  if (c!==undefined && (!c || !sha(c.sha) || !['needs-review','blocked'].includes(c.verdict?.state) ||
      !Array.isArray(c.verdict.findings) || !c.verdict.findings.every(f=>typeof f==='string'))) return false
  if (p.state==='review' && (!p.sourceSha || !c)) return false
  if (p.state==='accepted') return !!p.sourceSha && (d?.picked==='source' ||
    (d?.picked==='candidate' && c?.verdict.state==='needs-review'))
  return d===undefined
}
export function liveDeck(raw:unknown,scope:DeckScope):LiveDeck|null {
  const d = raw as LiveDeck
  if (!d || d.mode!=='live' || !scope.project || !scope.artifact || !sha(scope.version) ||
      d.project!==scope.project || d.artifact!==scope.artifact || d.version!==scope.version ||
      !Number.isSafeInteger(scope.pageCount) || scope.pageCount<1 || scope.pageCount>180 ||
      d.pageCount!==scope.pageCount || !Array.isArray(d.pages) || d.pages.length!==scope.pageCount ||
      !d.pages.every(validPage) || typeof d.exported!=='boolean' ||
      (d.exported && d.pages.some(p=>p.state!=='accepted'))) return null
  return d
}
export function credits(minor:number) {
  const digits=String(minor).padStart(7,'0')
  return (digits.slice(0,-6)+'.'+digits.slice(-6)).replace(/\.?0+$/,'')
}
export type LocalAction = 'prepare'|'source'|'candidate'|'export'
export function localAction(deck:LiveDeck,page:number,action:LocalAction) {
  const p=deck.pages[page-1]
  if (!p || deck.exported) return null
  const common={mode:'live',page,expectedAttempt:p.attempt,expectedDecisionVersion:p.decisionVersion}
  if (action==='export') return deck.pages.every(p=>p.state==='accepted')
    ? {mode:'live',action,expectedDecisions:deck.pages.map(p=>p.decisionVersion)} : null
  if (action==='prepare') return ['ready','expired'].includes(p.state) ? {...common,action} : null
  if (action!=='source' && action!=='candidate') return null
  if (!['ready','blocked','expired','review','accepted'].includes(p.state) || !p.sourceSha) return null
  if (action==='candidate' && (!['review','accepted'].includes(p.state) ||
      p.candidate?.verdict.state!=='needs-review')) return null
  return {...common,action:'choose',picked:action,confirmReviewed:true,
    sha:action==='source'?p.sourceSha:p.candidate!.sha}
}
