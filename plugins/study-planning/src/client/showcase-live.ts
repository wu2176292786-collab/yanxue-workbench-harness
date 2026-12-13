// Only a click starts generation; the host selects and deduplicates each page,
// resolves its price and settles only a successful image.
// Client-supplied prices, identities or approval proofs never enter a command.
export type DeckScope = { project:string; artifact:string; version:string; pageCount:number }
export const pageLabels = {
  ready:'可生成', submitted:'已提交，等待结果',
  uncertain:'结果未确认，请勿重复提交',
  blocked:'未生成，请检查本页', review:'请对照原页核对', accepted:'已确认',
}
export const checkLabels = { date:'日期与时间', people:'人数', safety:'安全提示', amount:'金额', text:'正文' }
export type ReviewCheck = {
  kind:keyof typeof checkLabels; status:'changed'|'uncertain'|'matched'|'protected'
  expected:string; observed?:string
}
export type LivePage = {
  number:number; state:keyof typeof pageLabels; attempt:number; decisionVersion:number
  maxCostMinor?:number; sourceSha?:string; canRetry?:boolean; canRedo?:boolean
  candidate?:{sha:string;verdict:{state:'blocked'|'needs-review';findings:string[];checks?:ReviewCheck[]}}
  decision?:{picked:'source'|'candidate'}
}
export type LiveBatch = {
  enabled:true; state:'idle'|'running'|'waiting'|'review'|'done'|'blocked'
  total:number; queued:number; active:number; completed:number; uncertain:number; failed:number
}
export type LiveDeck = DeckScope & { mode:'live'; pages:LivePage[]; exported:boolean; batch?:LiveBatch }

// Evidence is advisory. A matched or locked field is not an approval of
// the whole slide. Unknown, old-format and unverified results stay manual.
const validCheck = (check:ReviewCheck) => !!check &&
  typeof check.kind==='string' && Object.hasOwn(checkLabels,check.kind) &&
  ['changed','uncertain','matched','protected'].includes(check.status) &&
  typeof check.expected==='string' && check.expected.length<=300 &&
  (check.observed===undefined || (typeof check.observed==='string' && check.observed.length<=300))

export function reviewLevel(page:LivePage) {
  if (page.state==='blocked') return 'failed'
  if (page.state!=='review') return null
  const v=page.candidate?.verdict
  if (v?.state==='blocked' || v?.checks?.some(c=>c.status==='changed')) return 'changed'
  if (!v?.checks?.length || v.checks.some(c=>c.status==='uncertain')) return 'uncertain'
  return 'inspect'
}
export const reviewTitles = {changed:'疑似有误',uncertain:'需人工核对',failed:'生成失败',inspect:'待确认'}
export function reviewQueue(deck:LiveDeck) {
  const groups:Record<keyof typeof reviewTitles,LivePage[]>={changed:[],uncertain:[],failed:[],inspect:[]}
  for(const page of deck.pages) {
    const level=reviewLevel(page)
    if(level)groups[level].push(page)
  }
  return {groups, ordered:[...groups.changed,...groups.uncertain,...groups.failed,...groups.inspect]}
}
export function reviewDetails(page:LivePage) {
  const checks=page.candidate?.verdict.checks??[]
  return {
    warnings:[...checks.filter(c=>c.status==='changed'),...checks.filter(c=>c.status==='uncertain')],
    protected:checks.filter(c=>c.status==='protected'),
    matched:checks.filter(c=>c.status==='matched'),
  }
}
// Never invalidate an operator's current comparison as other slides arrive.
// Until the first deliberate navigation, surface the highest-risk ready page.
export function reviewTarget(deck:LiveDeck,selected?:number) {
  if (selected && deck.pages[selected-1]?.number===selected) return selected
  return reviewQueue(deck).ordered[0]?.number ??
    deck.pages.find(p=>p.state!=='accepted')?.number ?? 1
}

function validBatch(b:LiveBatch,pages:LivePage[]) {
  if (!b || b.enabled!==true || !['idle','running','waiting','review','done','blocked'].includes(b.state)) return false
  const count=(state:LivePage['state'])=>pages.filter(p=>p.state===state).length
  return b.total===pages.length && b.queued===count('ready') && b.active===count('submitted') &&
    b.completed===count('review')+count('accepted') && b.uncertain===count('uncertain') && b.failed===count('blocked')
}

const sha = (s:unknown) => typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
const validPage = (p:LivePage,i:number) => {
  if (!p || p.number!==i+1 || !Object.hasOwn(pageLabels,p.state) || typeof p.state!=='string' ||
      !Number.isSafeInteger(p.attempt) || p.attempt<1 || p.attempt>3 ||
      !Number.isSafeInteger(p.decisionVersion) || p.decisionVersion<0) return false
  if (p.canRetry!==undefined && typeof p.canRetry!=='boolean') return false
  if (p.canRedo!==undefined && typeof p.canRedo!=='boolean') return false
  const {maxCostMinor,candidate:c,decision:d} = p
  if (maxCostMinor!==undefined && (!Number.isSafeInteger(maxCostMinor) || maxCostMinor<=0)) return false
  if (p.sourceSha!==undefined && !sha(p.sourceSha)) return false
  if (c!==undefined && (!c || !sha(c.sha) || !['needs-review','blocked'].includes(c.verdict?.state) ||
      !Array.isArray(c.verdict.findings) || !c.verdict.findings.every(f=>typeof f==='string'))) return false
  if (c?.verdict.checks!==undefined && (!Array.isArray(c.verdict.checks) || c.verdict.checks.length>40 ||
      !c.verdict.checks.every(validCheck))) return false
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
      (d.batch!==undefined && !validBatch(d.batch,d.pages)) ||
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
/** This pilot dispatches exactly the sunburst model; never use another price row. */
export function batchPriceFromCatalog(raw:unknown):number|undefined {
  const data=raw as {pricing?:{imageModels?:unknown}}
  const rows=Array.isArray(data?.pricing?.imageModels)?data.pricing.imageModels:[]
  const matching=rows.filter(row=>row && row.model==='gpt-image-2.6-sunburst')
  if(matching.length!==1)return
  const credits=matching[0]?.creditsPerImage
  if(typeof credits!=='number'||!Number.isFinite(credits)||credits<=0)return
  const minor=Math.round(credits*1_000_000)
  if(Number.isSafeInteger(minor)&&minor>0&&Math.abs(credits-minor/1_000_000)<1e-8)return minor
}
export function batchEstimate(deck:LiveDeck):number|undefined {
  if (!deck.batch?.queued) return
  let total=0
  for (const p of deck.pages) if (p.state==='ready') {
    if (!p.maxCostMinor) return
    total+=p.maxCostMinor
    if (!Number.isSafeInteger(total)) return
  }
  return total
}

// Poll only while work is outstanding. Even after losing a POST response we only
// query state; slow down on transient errors and indeterminate provider receipts.
export function progressDelay(deck:LiveDeck,failures:number,unconfirmed:boolean) {
  const active=deck.batch?.state==='running' || deck.pages.some(p=>p.state==='submitted')
  const waiting=deck.batch?.state==='waiting' || deck.pages.some(p=>p.state==='uncertain')
  if (!active && !waiting && !unconfirmed && !failures) return null
  return Math.min(30000,(active ? 3500 : 12000)*2**Math.min(4,failures))
}

export type LocalAction = 'batch'|'retry'|'redo'|'generate'|'source'|'candidate'|'export'
export function localAction(deck:LiveDeck,page:number,action:LocalAction) {
  const p=deck.pages[page-1]
  if (!p || deck.exported) return null
  const common={mode:'live',page,expectedAttempt:p.attempt,expectedDecisionVersion:p.decisionVersion}
  const b=deck.batch
  const paused=b && (b.state==='running'||b.state==='waiting'||b.active>0||b.uncertain>0)
  if (action==='batch') return b?.enabled && !paused && b.queued>0 && ['idle','blocked'].includes(b.state)
    ? {mode:'live',action} : null
  if (action==='retry') return b?.enabled && !paused && p.state==='blocked' && p.canRetry===true && p.attempt<3
    ? {...common,action} : null
  // A new paid candidate is not recovery of a failed request. Bind it to
  // the exact candidate the user saw, not just the current page number.
  if (action==='redo') return b?.enabled && !paused && p.canRedo===true && p.state==='review' &&
    p.attempt<3 && !p.decision && p.sourceSha && p.candidate
    ? {...common,action,sha:p.candidate.sha} : null
  if (action==='export') return deck.pages.every(p=>p.state==='accepted')
    ? {mode:'live',action,expectedDecisions:deck.pages.map(p=>p.decisionVersion)} : null
  if (action==='generate') return !paused && p.state==='ready' ? {...common,action} : null
  if (action!=='source' && action!=='candidate') return null
  if (!['blocked','review','accepted'].includes(p.state) || !p.sourceSha) return null
  if (action==='candidate' && (!['review','accepted'].includes(p.state) ||
      p.candidate?.verdict.state!=='needs-review')) return null
  return {...common,action:'choose',picked:action,confirmReviewed:true,
    sha:action==='source'?p.sourceSha:p.candidate!.sha}
}

// A lost response followed by an unchanged GET does not prove that the
// request was never sent. Fence the old attempt, including the batch shortcut.
export function generationFence(deck:LiveDeck,page:number,action:LocalAction) {
  if (action==='batch') {
    const queued=deck.pages.filter(p=>p.state==='ready')
    return (next:LiveDeck)=>next.batch?.state!=='running' && next.batch?.state!=='waiting' &&
      queued.every(p=>next.pages[p.number-1].state==='ready' && next.pages[p.number-1].attempt===p.attempt)
  }
  if (action==='retry'||action==='generate'||action==='redo') {
    const before=deck.pages[page-1]
    return (next:LiveDeck)=>{
      const now=next.pages[page-1]
      return now.attempt===before.attempt && now.state===before.state
    }
  }
  return null
}
