const tagged = /^[a-f0-9]{64}$/
type State = 'idle' | 'pending' | 'review' | 'accepted' | 'omitted'
export const a5ArtLabels:Record<State,string> = {
  idle:'未生成',pending:'等待出图，可查询进度',review:'待核对',accepted:'已采用',omitted:'保留无图',
}
const rejected = {
  envelope:'未收到完整图片', format:'图片格式不合要求', dimensions:'图片尺寸不合要求', staging:'插画未成功保存',
}
export function slotLabel(slot:Slot) {
  if (slot.state==='pending') {
    const message=slot.rejectedReason ? rejected[slot.rejectedReason]+'，本次未扣工作台积分。' : '结果尚未确认，可查询原任务。'
    return message+(slot.skipArt?'已保留无图，可继续出件。':'可先保留无图，不会重新提交。')
  }
  if (slot.state==='review'&&slot.skipArt) return '已收到插画，目前保留无图。可查看后采用，无需重新生成。'
  return a5ArtLabels[slot.state]
}
export interface Slot {
  slot:string; page:number; state:State; attempt:number;
  digest?:string; canGenerate:boolean; skipArt?:true; rejectedReason?:keyof typeof rejected
}
export interface View {available:boolean; status:Slot[]}
export function a5PriceMinor(value:unknown) {
  const rows=(value as {pricing?:{imageModels?:unknown}}|null)?.pricing?.imageModels
  if(!Array.isArray(rows))return
  const prices=rows.filter(r=>r?.model==='gpt-image-2.6-flare')
  const v=prices.length===1?prices[0]?.creditsPerImage:undefined
  if(typeof v!=='number'||!Number.isFinite(v)||v<=0)return
  const minor=Math.round(v*1_000_000)
  if(Number.isSafeInteger(minor)&&minor>0&&Math.abs(v-minor/1_000_000)<1e-8)return minor
}
export function decodeA5Art(value:unknown, planningRevision:number, draftRevision:number):View|null {
  const r=value as {available?:unknown;scope?:{planningRevision?:unknown;draftRevision?:unknown};status?:unknown}|null
  if(typeof r?.available!=='boolean'||r.scope?.planningRevision!==planningRevision||r.scope?.draftRevision!==draftRevision||
    !Array.isArray(r.status)||r.status.length>6)return null
  const result:Slot[]=[]
  for(const s of r.status){
    if(!s||typeof s.slot!=='string'||!/^[-A-Za-z0-9_]{1,64}$/.test(s.slot)||
      !Number.isInteger(s.page)||s.page<1||s.page>14||
      !Object.hasOwn(a5ArtLabels,s.state)||!Number.isInteger(s.attempt)||s.attempt<0||s.attempt>3||
      typeof s.canGenerate!=='boolean'||
      (s.state==='pending'&&(s.attempt===0||s.canGenerate))||
      (s.state==='accepted'&&s.canGenerate)||
      (s.skipArt!==undefined&&(s.skipArt!==true||!['pending','review'].includes(s.state)))||
      (s.rejectedReason!==undefined&&(s.state!=='pending'||typeof s.rejectedReason!=='string'||!Object.hasOwn(rejected,s.rejectedReason)))||
      ((s.state==='review'||s.state==='accepted')&&(typeof s.digest!=='string'||!tagged.test(s.digest)))||
      result.some(a=>a.slot===s.slot))return null
    result.push({slot:s.slot,page:s.page,state:s.state,attempt:s.attempt,canGenerate:s.canGenerate,
      ...(s.skipArt?{skipArt:true}:{}),...(s.rejectedReason?{rejectedReason:s.rejectedReason}:{}),
      ...(typeof s.digest==='string'&&tagged.test(s.digest)?{digest:s.digest}:{})})
  }
  return {available:r.available,status:result}
}
