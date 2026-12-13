// One explicit click = one page attempt. The host authenticates and deduplicates
// the attempt, resolves its price and settles only a successful image.
// Client-supplied prices, identities or approval proofs never enter a command.
export type DeckScope = { project:string; artifact:string; version:string; pageCount:number }
export const pageLabels = {
  ready:'可生成', submitted:'已提交，等待结果',
  uncertain:'结果未确认，请勿重复提交',
  blocked:'暂不能制作，请核对预算或保留原页', review:'请对照原页审核', accepted:'已确认',
}
export type LivePage = {
  number:number; state:keyof typeof pageLabels; attempt:number; decisionVersion:number
  maxCostMinor?:number; sourceSha?:string
  candidate?:{sha:string;verdict:{state:'blocked'|'needs-review';findings:string[]}}
  decision?:{picked:'source'|'candidate'}
}
export type LiveDeck = DeckScope & { mode:'live'; pages:LivePage[]; exported:boolean }

const sha = (s:unknown) => typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
const validPage = (p:LivePage,i:number) => {
  if (!p || p.number!==i+1 || !Object.hasOwn(pageLabels,p.state) || typeof p.state!=='string' ||
      !Number.isSafeInteger(p.attempt) || p.attempt<1 || p.attempt>3 ||
      !Number.isSafeInteger(p.decisionVersion) || p.decisionVersion<0) return false
  const {maxCostMinor,candidate:c,decision:d} = p
  if (maxCostMinor!==undefined && (!Number.isSafeInteger(maxCostMinor) || maxCostMinor<=0)) return false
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
export function showcaseProgress(deck:LiveDeck) {
  const adopted = deck.pages.filter(p=>p.state==='accepted' && p.decision?.picked==='candidate').length
  const original = deck.pages.filter(p=>p.state==='accepted' && p.decision?.picked==='source').length
  return { adopted, original, remaining:deck.pageCount-adopted-original,
    allEnhanced:deck.pageCount>0 && adopted===deck.pageCount }
}
export function credits(minor:number) {
  const digits=String(minor).padStart(7,'0')
  return (digits.slice(0,-6)+'.'+digits.slice(-6)).replace(/\.?0+$/,'')
}
export type LocalAction = 'generate'|'source'|'candidate'|'export'
export function localAction(deck:LiveDeck,page:number,action:LocalAction) {
  const p=deck.pages[page-1]
  if (!p || deck.exported) return null
  const common={mode:'live',page,expectedAttempt:p.attempt,expectedDecisionVersion:p.decisionVersion}
  if (action==='export') return deck.pages.every(p=>p.state==='accepted')
    ? {mode:'live',action,expectedDecisions:deck.pages.map(p=>p.decisionVersion)} : null
  if (action==='generate') return p.state==='ready' ? {...common,action} : null
  if (action!=='source' && action!=='candidate') return null
  if (!['ready','blocked','review','accepted'].includes(p.state) || !p.sourceSha) return null
  if (action==='candidate' && (!['review','accepted'].includes(p.state) ||
      p.candidate?.verdict.state!=='needs-review')) return null
  return {...common,action:'choose',picked:action,confirmReviewed:true,
    sha:action==='source'?p.sourceSha:p.candidate!.sha}
}
