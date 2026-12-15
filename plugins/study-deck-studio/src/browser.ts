import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { resolveTenantToken } from './planning-client.ts'

export async function verifiedDeckWrite(req: IncomingMessage): Promise<IncomingMessage | null> {
  if (req.headers['x-yx-actor'] === 'agent') return null
  if (process.env.NODE_ENV === 'development' && process.env.YX_LOCAL_TRUST_BROWSER === '1' && !resolveTenantToken()) return req
  const proof = req.headers['x-yx-browser-proof']
  if (typeof proof !== 'string') return null
  const chunks: Buffer[] = []
  let received = 0
  for await (const chunk of req) {
    received += chunk.length
    if (received > 6 * 1024 * 1024) return null
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks)
  const base = process.env.YX_STUDY_API_BASE ?? 'http://127.0.0.1:8896'
  const token = resolveTenantToken()
  if (!token) return null
  const response = await fetch(new URL('/api/browser-proof/deck', base), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-yx-browser-proof': proof },
    body: JSON.stringify({ path: req.url, type: req.headers['content-type'] ?? '',
      digest: createHash('sha256').update(raw).digest('hex') }),
  })
  if (!response.ok || (await response.json() as { verified?: boolean }).verified !== true) return null
  return Object.assign(Readable.from([raw]), { headers: req.headers, method: req.method, url: req.url }) as IncomingMessage
}
