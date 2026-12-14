// One private, persistent local volume shared by all gateway processes on ONE host.
// Never expire reservations: a crash after dispatch is indistinguishable from a
// crash before dispatch. A missing receipt is NOT proof that nothing was sent.
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { crc32, inflateSync } from 'node:zlib'

export interface ShowcaseReceiptScope {
  tenantId: string
  instanceId: string
  requestKey: string
  requestSha: string
}
export interface ShowcaseReceipt {
  state: 'reserved' | 'unknown' | 'completed' | 'not-dispatched'
  updatedAt: number
  png?: Buffer
  sha256?: string
}
const limit = 8 * 1024 * 1024
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const invalid = (): never => { throw new Error('invalid showcase PNG') }

// Deliberately narrow provider contract. Bound both compressed and expanded bytes;
// an IHDR and an IEND alone do not prove that even one scanline exists.
function verify(bytes: Uint8Array, profile: "ppt" | "student-a5" = "ppt"): Buffer {
  if (!(bytes instanceof Uint8Array) || bytes.length < 57 || bytes.length > limit) invalid()
  const b = Buffer.from(bytes)
  if (b.toString('hex', 0, 8) !== '89504e470d0a1a0a' || b.readUInt32BE(8) !== 13 ||
      b.toString('latin1', 12, 16) !== 'IHDR' || b[24] !== 8 || ![2, 6].includes(b[25]!) ||
      b.readUIntBE(26, 3) !== 0) invalid()
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20)
  const ratioOK = profile === 'student-a5'
    ? [2/3,3/2].some(ratio=>Math.abs((w/h)/ratio-1)<=.02)
    : Math.abs(w/h-16/9)<=.008
  if (w < 640 || h < (profile === 'student-a5' ? 640 : 360) || w * h > 16_000_000 || !ratioOK) invalid()
  const chunks: Buffer[] = []
  let n = 0, ended = false
  for (let i = 8; i + 12 <= b.length;) {
    const len = b.readUInt32BE(i), end = i + 8 + len
    if (++n > 8192 || end + 4 > b.length || crc32(b.subarray(i + 4, end)) !== b.readUInt32BE(end)) invalid()
    const type = b.toString('latin1', i + 4, i + 8)
    if (type === 'IEND') {
      if (len || end + 4 !== b.length || !chunks.length) invalid()
      const stride = w * (b[25] === 2 ? 3 : 4) + 1
      const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: stride * h })
      if (raw.length !== stride * h) invalid()
      for (let row = 0; row < h; row++) if (raw[row * stride]! > 4) invalid()
      return b
    }
    if (type === 'IDAT') {
      if (ended) invalid()
      chunks.push(b.subarray(i + 8, end))
    } else if (i !== 8) {
      if (!/^[a-z][a-zA-Z]{3}$/.test(type) || type === 'acTL') invalid()
      if (chunks.length) ended = true
    }
    i = end + 4
  }
  return invalid()
}

function params(s: ShowcaseReceiptScope) {
  const ids = [s.tenantId, s.instanceId, s.requestKey]
  if (ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 256 ||
      /[\u0000-\u001f\u007f\ud800-\udfff]/.test(id)) ||
      typeof s.requestSha !== 'string' || !/^[0-9a-f]{64}$/.test(s.requestSha)) {
    throw new Error('invalid showcase receipt scope')
  }
  return [...ids, s.requestSha]
}

export function createShowcaseReceiptStore(filename: string) {
  if (!isAbsolute(filename)) throw new Error('persistent showcase receipt path required')
  const db = new DatabaseSync(filename)
  try {
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS showcase_receipts (
        tenant TEXT NOT NULL, instance TEXT NOT NULL, request_key TEXT NOT NULL, request_sha TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('reserved','unknown','completed','not-dispatched')),
        updated INTEGER NOT NULL, png BLOB, sha TEXT,
        PRIMARY KEY(tenant,instance,request_key),
        CHECK((state='completed' AND png IS NOT NULL AND length(png) BETWEEN 57 AND ${limit}
               AND sha IS NOT NULL AND length(sha)=64)
           OR (state!='completed' AND png IS NULL AND sha IS NULL))
      ) STRICT;`)
    const where = 'tenant=? AND instance=? AND request_key=? AND request_sha=?'
    const read = db.prepare(`SELECT state,updated,png,sha FROM showcase_receipts WHERE ${where}`)
    const insert = db.prepare(`INSERT INTO showcase_receipts VALUES (?,?,?,?,'reserved',?,NULL,NULL)
      ON CONFLICT(tenant,instance,request_key) DO NOTHING`)
    const change = db.prepare(`UPDATE showcase_receipts SET state=?, updated=?, png=?, sha=?
      WHERE ${where} AND (state='reserved' OR (state='unknown' AND ?='completed'))`)

    function lookup(scope: ShowcaseReceiptScope): ShowcaseReceipt | null {
      const row = read.get(...params(scope))
      if (!row) return null
      const receipt = { state: row.state as ShowcaseReceipt['state'], updatedAt: Number(row.updated) }
      if (receipt.state !== 'completed') return receipt
      if (!(row.png instanceof Uint8Array) || row.png.length > limit || digest(row.png) !== row.sha) {
        throw new Error('corrupt showcase receipt')
      }
      return { ...receipt, png: Buffer.from(row.png), sha256: row.sha as string }
    }
    function transition(scope: ShowcaseReceiptScope, state: ShowcaseReceipt['state'], png?: Buffer): ShowcaseReceipt {
      const sha256 = png && digest(png)
      const updatedAt = Date.now()
      const changed = change.run(state, updatedAt, png ?? null, sha256 ?? null, ...params(scope), state)
      if (changed.changes !== 1) {
        const prior = lookup(scope)
        if (prior?.state === state && prior.sha256 === sha256) return prior
        throw new Error('invalid showcase receipt transition')
      }
      return png ? { state, updatedAt, png, sha256 } : { state, updatedAt }
    }
    return {
      claim(scope: ShowcaseReceiptScope) {
        const updatedAt = Date.now()
        const claimed = insert.run(...params(scope), updatedAt).changes === 1
        const receipt: ShowcaseReceipt | null = claimed ? { state: 'reserved', updatedAt } : lookup(scope)
        if (!receipt) throw new Error('showcase request conflict')
        return { claimed, receipt }
      },
      lookup,
      complete: (scope: ShowcaseReceiptScope, png: Uint8Array) => transition(scope, 'completed', verify(png)),
      markUnknown: (scope: ShowcaseReceiptScope) => transition(scope, 'unknown'),
      // Only for a proven local rejection before dispatch. Never on timeout or HTTP failure.
      markNotDispatched: (scope: ShowcaseReceiptScope) => transition(scope, 'not-dispatched'),
      close: () => db.close(),
    }
  } catch (err) {
    db.close()
    throw err
  }
}
export type ShowcaseReceiptStore = ReturnType<typeof createShowcaseReceiptStore>

export { verify as verifyShowcasePng }
