import {createHash,createHmac} from 'node:crypto';

export const studentA5ProofHeader = 'x-yx-a5-browser-proof';
const pathPattern = /^\/study\/api\/projects\/(p_[A-Za-z0-9_-]{1,90})\/planning\/student-a5\/art\/generate$/;
const identity = /^[A-Za-z0-9_-]{2,128}$/;

export function studentA5ProjectId(path:string|undefined) {
  return typeof path==='string' ? pathPattern.exec(path)?.[1] ?? null : null;
}

/** Call only after resolving the browser's platform session and its instance.
 * No separate approval screen: this is proof of transport and the exact click. */
export function issueStudentA5BrowserProof(
  secret:string, tenant:string, instance:string, project:string, raw:Buffer, now:number,
) {
  if(!/^[a-f0-9]{64,128}$/.test(secret) || !identity.test(tenant) || !identity.test(instance) ||
     !/^p_[A-Za-z0-9_-]{1,90}$/.test(project) || raw.length>8192 || !raw.length) return null;
  const stamp=String(Math.floor(now/1000));
  const digest=createHash('sha256').update(raw).digest('hex');
  const token=createHmac('sha256',secret).update(JSON.stringify(['a5-browser-v1',tenant,instance,project,stamp,digest])).digest('hex');
  return stamp+'.'+instance+'.'+token;
}

export function currentStudentA5Quote(pricing: unknown, wallet: unknown) {
  const rows=(pricing as {imageModels?:unknown} | null)?.imageModels;
  if(!Array.isArray(rows))return null;
  const matched=rows.filter(x=>x && x.model==='gpt-image-2.6-flare');
  if(matched.length!==1)return null;
  const price=matched[0].creditsPerImage;
  const available=(wallet as {availableCredits?:unknown} | null)?.availableCredits;
  if(typeof price!=='number' || typeof available!=='number' || !Number.isFinite(price) ||
    !Number.isFinite(available) || price<=0 || available<0)return null;
  const priceMinor=Math.round(price*1_000_000), availableMinor=Math.floor(available*1_000_000+1e-7);
  if(!Number.isSafeInteger(priceMinor)||!Number.isSafeInteger(availableMinor)||
    priceMinor<=0||Math.abs(price-priceMinor/1_000_000)>1e-8)return null;
  return {priceMinor,affordable:availableMinor>=priceMinor};
}
