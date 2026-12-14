import { createHash } from 'node:crypto'
import type { AuthenticatedShowcaseCaller } from './showcase-dispatch.ts'
import { verifyShowcasePng, type ShowcaseReceiptScope, type ShowcaseReceipt } from './showcase-receipts.ts'

type Query = Readonly<Pick<ShowcaseReceiptScope,'requestKey'|'requestSha'>>
interface ReceiptReader {
  /** Resolve an independent read credential AND permission on this exact attempt
   * from trusted records. Neither approval proofs nor client actor headers suffice. */
  authorize(key:string, query:Query): Promise<AuthenticatedShowcaseCaller|null>
  lookup(scope:ShowcaseReceiptScope): ShowcaseReceipt|null
}
const headers = { 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff' }
const state = (status:number, state:string) => Response.json({state}, {status, headers})
const id = (s:unknown):s is string => typeof s === 'string' && s.length > 0 && s.length <= 256 &&
  s.trim() === s && !/[\u0000-\u001f\u007f\ud800-\udfff]/.test(s)

// No provider dependency or write capability. A missing receipt does NOT mean
// that a submission failed or that automatic resubmission is safe.
export function createShowcaseReceiptHandler(reader:ReceiptReader) {
  return async (receiptKey:unknown, input:unknown):Promise<Response> => {
    try {
      if(typeof receiptKey !== 'string' || !/^[!-~]{32,4096}$/.test(receiptKey)) return state(403,'denied')
      if(!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).length !== 2 || !Object.hasOwn(input,'requestKey') ||
        !Object.hasOwn(input,'requestSha')) return state(400,'invalid')
      const {requestKey,requestSha} = input as Query
      if(!id(requestKey) || typeof requestSha !== 'string' || !/^[a-f0-9]{64}$/.test(requestSha) ||
        requestKey === receiptKey || requestSha === receiptKey) return state(400,'invalid')
      const caller = await reader.authorize(receiptKey,Object.freeze({requestKey,requestSha}))
      if(!caller || !id(caller.tenantId) || !id(caller.instanceId) || !id(caller.actorId)) return state(403,'denied')
      const row = reader.lookup({tenantId:caller.tenantId,instanceId:caller.instanceId,requestKey,requestSha})
      if(row === null) return state(404,'not-found')
      if(!Number.isSafeInteger(row.updatedAt) || row.updatedAt < 0 ||
        (row.state !== 'completed' && (row.png !== undefined || row.sha256 !== undefined))) return state(503,'unavailable')
      switch(row.state) {
        case 'reserved': return state(202,'reserved')
        case 'unknown': return state(409,'unknown')
        case 'not-dispatched': return state(422,'not-dispatched')
        case 'completed': {
          if(!row.png) return state(503,'unavailable')
          const png = verifyShowcasePng(row.png)
          const sha = createHash('sha256').update(png).digest('hex')
          if(sha !== row.sha256) return state(503,'unavailable')
          return new Response(new Uint8Array(png), {status:200, headers:{...headers,
            'Content-Type':'image/png','X-Showcase-State':'completed','X-Showcase-Sha256':sha}})
        }
        default: return state(503,'unavailable')
      }
    } catch { return state(503,'unavailable') }
  }
}
