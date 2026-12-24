/** Compose trusted slot lookup, authoritative pricing, one-time consent and signing.
 * Not mounted. A production bridge must implement the trusted identity and confirmation ports.
 */
import type { ShowcaseChallengeContext, createShowcaseChallengeStore } from './showcase-challenge.ts';
import { issueShowcaseApproval, type ShowcaseApprovalScope } from './showcase-approval.ts';
import { quoteShowcasePage } from './showcase-price.ts';

export interface ShowcaseLiveSlot {
  context: ShowcaseChallengeContext;
  attempt: Omit<ShowcaseApprovalScope,'maxCostMinor'>;
}
type PriceMap = Parameters<typeof quoteShowcasePage>[0];
export interface ShowcaseApprovalServicePorts {
  /** Reads authenticated, current session/instance membership, the immutable artifact
   * and the exact allocated page attempt. No client roles, model, bytes or price.
   */
  getSlot(input:{sessionCredential:string;slotId:string}):Promise<ShowcaseLiveSlot|null>;
  pricing():Promise<PriceMap>;
  /** A trusted management-domain button/proven approval bound to this session,
   * opaque slot, and review challenge. Mere request metadata is not evidence.
   */
  confirmed(input:{slotId:string;challengeId:string;confirmationId:string;context:ShowcaseChallengeContext}):Promise<boolean>;
  challenges: Pick<ReturnType<typeof createShowcaseChallengeStore>,'issue'|'consume'>;
  signingSecret: string;
}
const unavailable=():never=>{throw Error('Showcase approval unavailable')};
export function createShowcaseApprovalService(p:ShowcaseApprovalServicePorts){
  if(typeof p.signingSecret!=='string'||p.signingSecret.trim()!==p.signingSecret||Buffer.byteLength(p.signingSecret)<32) unavailable();
  async function resolve(sessionCredential:string,slotId:string){
    const slot=await p.getSlot({sessionCredential,slotId});
    if(!slot)return unavailable();
    const price=quoteShowcasePage(await p.pricing(),slot.attempt.model);
    return {context:slot.context,scope:{...slot.attempt,maxCostMinor:price.maxCostMinor}};
  }
  return {
    async prepare(sessionCredential:string,slotId:string){
      const {context,scope}=await resolve(sessionCredential,slotId);
      return {...p.challenges.issue(context,scope),model:scope.model,projectId:context.projectId,artifactId:context.artifactId,
        page:scope.page,maxCostMinor:scope.maxCostMinor};
    },
    async approve(sessionCredential:string,slotId:string,challengeId:string,confirmationId:string){
      // Re-resolve; changed membership, page, source, model or price cannot consume the previous challenge.
      const who=await resolve(sessionCredential,slotId);
      if(!await p.confirmed({slotId,challengeId,confirmationId,context:who.context})) return unavailable();
      const {context,scope}=await resolve(sessionCredential,slotId);
      p.challenges.consume(challengeId,context,scope);
      // Failure after consume leaves an unusable challenge, never a reusable paid permit.
      const token=issueShowcaseApproval({session:context.session,instance:context.instance,projectId:context.projectId,humanApproved:true},
        scope,p.signingSecret,120);
      return {token,scope};
    },
  };
}
