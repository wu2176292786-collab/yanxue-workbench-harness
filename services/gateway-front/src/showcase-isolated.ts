/** Server-only: load from a trusted frozen manifest, never request headers or body.
 * Use only with a dedicated isolated front and verified single-deployment LiteLLM. */
import { createShowcaseDispatcher, showcaseRequestSha, type AuthenticatedShowcaseCaller,
  type ShowcaseEdit, type DispatchResult } from './showcase-dispatch.ts'
import type { ShowcaseBindings } from './showcase-proof.ts'
import { createShowcaseReceiptStore, verifyShowcasePng } from './showcase-receipts.ts'
import { normalizeShowcaseResult } from './showcase-result.ts'

const origin = 'http://showcase-gateway-front:4000'
const sizes = ['1920x1080','1536x864','2048x1152','1280x720'] as const
const maxResponse = Math.ceil(8 * 1024 * 1024 / 3) * 4 + 65536
interface PilotConfig {
  mode: 'isolated-pilot'
  pinnedNoFallback: true
  gatewayUrl: typeof origin
  gatewayKey: string
  signingSecret: string
  receiptPath: string
  size: typeof sizes[number]
  grants: readonly ShowcaseBindings[]
}
async function readOne(response: Response): Promise<DispatchResult> {
  const unknown = {kind:'unknown'} as const
  if (response.status !== 200 || !response.body || response.redirected ||
      Number(response.headers.get('content-length')) > maxResponse ||
      !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel()
    return unknown
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const {done,value} = await reader.read()
    if (done) break
    size += value.length
    if (size > maxResponse || chunks.length >= 16384) {
      await reader.cancel()
      return unknown
    }
    chunks.push(value)
  }
  return normalizeShowcaseResult(Buffer.concat(chunks,size))
}

export function createIsolatedShowcaseGateway(options: PilotConfig) {
  const {mode,pinnedNoFallback,gatewayUrl,gatewayKey,signingSecret,receiptPath,size,grants} = options
  if (mode !== 'isolated-pilot' || pinnedNoFallback !== true || gatewayUrl !== origin ||
      typeof gatewayKey !== 'string' || !/^sk-[A-Za-z0-9_-]{16,512}$/.test(gatewayKey) ||
      typeof signingSecret !== 'string' || Buffer.byteLength(signingSecret) < 32 ||
      signingSecret.trim() !== signingSecret || signingSecret === gatewayKey ||
      !sizes.includes(size) || !Array.isArray(grants) || grants.length < 1 || grants.length > 3) {
    throw Error('isolated showcase configuration rejected')
  }
  const approved = new Map<string, {sha:string, price:number}>()
  const {tenantId,instanceId,actorId,projectId,sourceSha} = grants[0]!
  const identity = Object.freeze({tenantId,instanceId,actorId})
  const matches = (c:AuthenticatedShowcaseCaller) => c?.tenantId === tenantId &&
    c.instanceId === instanceId && c.actorId === actorId
  const pages = new Set<number>()
  for (const grant of grants) {
    if (!matches(grant) || grant.projectId !== projectId || grant.sourceSha !== sourceSha ||
        grant.model !== 'gpt-image-2.6-sunburst' ||
        ![tenantId,instanceId,actorId,projectId,grant.requestKey].every(v =>
          typeof v === 'string' && /^[^\s\p{Cc}]{1,256}$/u.test(v)) ||
        ![sourceSha,grant.imageSha,grant.promptSha].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)) ||
        approved.has(grant.requestKey) || pages.has(grant.page) || ![1,2,3].includes(grant.page) ||
        ![1,2,3].includes(grant.attempt) || !Number.isSafeInteger(grant.maxCostMinor) || grant.maxCostMinor < 1) {
      throw Error('invalid isolated showcase grant')
    }
    pages.add(grant.page)
    approved.set(grant.requestKey,{sha:showcaseRequestSha(grant), price:grant.maxCostMinor})
  }
  const receipts = createShowcaseReceiptStore(receiptPath)
  const dispatcher = createShowcaseDispatcher({
    signingSecret, receipts,
    async authorize(_, binding) {
      const grant = approved.get(binding.requestKey)
      return grant && grant.sha === showcaseRequestSha(binding) ? {costMinor:grant.price} : null
    },
    async dispatch(edit, _, {requestSha}) {
      const form = new FormData()
      form.set('model',edit.model)
      form.set('size',size)
      form.set('quality','high')
      form.set('response_format','b64_json')
      form.set('prompt',edit.prompt)
      form.set('image',new Blob([new Uint8Array(edit.image)],{type:'image/png'}),'slide.png')
      const response = await fetch(origin+'/v1/images/edits',{
        method:'POST', redirect:'error', signal:AbortSignal.timeout(300_000),
        headers:{authorization:'Bearer '+gatewayKey,'idempotency-key':requestSha,'x-request-id':'req_'+requestSha.slice(0,26)},
        body:form,
      })
      return readOne(response)
    },
  })
  return {
    async submit(caller:AuthenticatedShowcaseCaller,edit:ShowcaseEdit,token:string) {
      if (!matches(caller) || !approved.has(edit.requestKey)) throw Error('isolated showcase denied')
      return dispatcher.submit(identity,{...edit,image:verifyShowcasePng(edit.image)},token)
    },
    lookup(caller:AuthenticatedShowcaseCaller,key:string,sha:string) {
      const grant = approved.get(key)
      if (!matches(caller) || !grant || grant.sha !== sha) return null
      return dispatcher.lookup(identity,key,sha)
    },
    close: () => receipts.close(),
  }
}
