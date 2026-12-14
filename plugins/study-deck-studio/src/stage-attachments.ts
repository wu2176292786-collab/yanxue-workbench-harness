import type { IncomingMessage } from 'node:http'
import { randomUUID } from 'node:crypto'
import { DeckFileError } from './deck-file.ts'

const MAX_UPLOAD = 6 * 1024 * 1024
type Source = { project: string; artifact: string; version: string }
export function createStageAttachments() {
  const pending = new Map<string, Source & { expiresAt: number; bytes: Buffer }>()
  return {
    async add(req: IncomingMessage, source: Source) {
      const length = Number(req.headers['content-length'])
      if (req.headers['sec-fetch-site'] !== 'same-origin' || req.headers['content-type'] !== 'image/png' ||
          !Number.isSafeInteger(length) || length < 45 || length > MAX_UPLOAD) {
        throw new DeckFileError('invalid_attachment', '请选择一张不超过 6 MB 的 PNG。')
      }
      const gathered: Buffer[] = []
      let received = 0
      for await (const chunk of req) {
        received += chunk.length
        if (received > length) throw new DeckFileError('invalid_attachment', '图片超过大小限制。')
        gathered.push(chunk)
      }
      const bytes = Buffer.concat(gathered)
      if (bytes.length !== length || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
        throw new DeckFileError('invalid_attachment', '该附件不是有效的 PNG。')
      }
      for (const [key, value] of pending) if (value.expiresAt < Date.now()) pending.delete(key)
      if (pending.size >= 8) throw new DeckFileError('attachment_limit', '当前要处理的图片太多，请完成或稍后重试。')
      const id = randomUUID()
      pending.set(id, { ...source, expiresAt: Date.now() + 10 * 60_000, bytes })
      return id
    },
    read(id: string, project: string, artifact: string, version: string) {
      const item = pending.get(id)
      if (!item || item.expiresAt < Date.now() || item.project !== project || item.artifact !== artifact || item.version !== version) {
        throw new DeckFileError('invalid_attachment', '图片不属于这份稿件，或已过期。请重新选择。')
      }
      pending.delete(id)
      return item.bytes
    },
  }
}
