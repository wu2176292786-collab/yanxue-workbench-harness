const maxBytes = 8 * 1024 * 1024
const maxEncoded = Math.ceil(maxBytes / 3) * 4
const maxEnvelope = maxEncoded + 64 * 1024

type Result = {kind:'png'; bytes:Buffer} | {kind:'unknown'}

/**
 * Parse only a single, already-inlined provider response. Never fetch a URL
 * or infer a retry-safe failure after dispatch. The receipt store must still
 * validate PNG chunks, dimensions, CRC and decompression before settlement.
 */
export function normalizeShowcaseResult(payload: Uint8Array): Result {
  const candidate = inspectInlinePng(payload)
  return candidate.kind === 'png' ? candidate : {kind:'unknown'}
}

/** Fixed categories only. Never attach a raw field, URL or provider error. */
export function inspectInlinePng(payload: Uint8Array) {
  const unknown = {kind:'unknown',reason:'envelope'} as const
  const malformed = {kind:'unknown',reason:'format'} as const
  if (!(payload instanceof Uint8Array) || !payload.length || payload.length > maxEnvelope) return unknown
  try {
    const body = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(payload))
    if (!body || body.error != null || !Array.isArray(body.data) || body.data.length !== 1) return unknown
    const item = body.data[0]
    if (!item || item.error != null || !Object.hasOwn(item, 'b64_json')) return unknown
    const encoded = item.b64_json
    if (typeof encoded !== 'string' || !encoded.length || encoded.length > maxEncoded || encoded.length % 4) return malformed
    const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
    const size = encoded.length / 4 * 3 - padding
    if (size < 57 || size > maxBytes) return malformed
    // Buffer.from accepts whitespace, URL-safe characters and nonzero padding bits.
    const bytes = Buffer.from(encoded, 'base64')
    if (bytes.length !== size || bytes.toString('base64') !== encoded ||
        bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
        bytes.toString('hex', size - 12) !== '0000000049454e44ae426082') return malformed
    return {kind:'png', bytes} as const
  } catch {
    return unknown
  }
}
