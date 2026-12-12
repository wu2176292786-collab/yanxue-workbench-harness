import { createHmac, timingSafeEqual } from 'node:crypto'

const purpose = 'yx-showcase-page-v1'
const ids = ['tenantId', 'instanceId', 'projectId', 'model', 'requestKey', 'actorId'] as const
const hashes = ['sourceSha', 'imageSha', 'promptSha'] as const
const fields = [...ids, ...hashes, 'page', 'attempt', 'maxCostMinor'] as const

export type ShowcaseBindings = Record<typeof ids[number] | typeof hashes[number], string> & {
  page: number
  attempt: number
  maxCostMinor: number
}
export type ShowcaseClaims = ShowcaseBindings & { purpose: typeof purpose; iat: number; exp: number }

function integer(value: number, minimum: number, maximum = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum
}

/**
 * Supply scope and approved limits from trusted records, not client actor/role
 * headers. Recompute content hashes from actual inputs. Verification is pure:
 * the caller must enforce pricing and atomically reserve requestKey before use.
 */
export function verifyShowcaseProof(
  token: unknown,
  secret: string | Uint8Array,
  expected: ShowcaseBindings,
  nowSec = Math.floor(Date.now() / 1000),
): ShowcaseClaims | null {
  if (typeof token !== 'string' || token.length > 16384 || !expected || !integer(nowSec, 0)) return null
  if (typeof secret !== 'string' && !(secret instanceof Uint8Array)) return null
  if (Buffer.byteLength(secret) < 32 || (typeof secret === "string" && secret.trim() !== secret)) return null
  const [payload, signature, ...extra] = token.split('.')
  if (!payload || !signature || extra.length || !/^[A-Za-z0-9_-]+$/.test(payload) ||
      !/^[A-Za-z0-9_-]{43}$/.test(signature)) return null
  const mac = createHmac('sha256', secret).update(payload, 'ascii').digest('base64url')
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(signature))) return null

  try {
    const bytes = Buffer.from(payload, 'base64url')
    if (bytes.toString('base64url') !== payload) return null
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const c = JSON.parse(json) as ShowcaseClaims
    // Issuer uses compact JSON.stringify. Reject duplicate keys and ambiguous encodings.
    if (!c || c.purpose !== purpose || JSON.stringify(c) !== json ||
        Object.keys(c).length !== fields.length + 3) return null
    if (!integer(c.iat, 0) || !integer(c.exp, 1) || c.iat > nowSec ||
        c.exp <= nowSec || c.exp - c.iat > 120) return null
    if (!integer(c.page, 1, 180) || !integer(c.attempt, 1, 3) || !integer(c.maxCostMinor, 1)) return null
    for (const key of ids) {
      const value = c[key]
      if (typeof value !== 'string' || !value.length || value.length > 256 || Buffer.from(value).toString() !== value ||
          /[\s\x00-\x1f\x7f-\x9f]/u.test(value)) return null
    }
    for (const key of hashes) {
      if (typeof c[key] !== 'string' || !/^[a-f0-9]{64}$/.test(c[key])) return null
    }
    for (const key of fields) {
      if (!Object.hasOwn(expected, key) || c[key] !== expected[key]) return null
    }
    return c
  } catch {
    return null
  }
}
