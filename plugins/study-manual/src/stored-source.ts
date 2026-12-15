import { createHash, randomBytes, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export const captions = {
  student: { intro: '课程简介', packing: '行前准备', schedule: '行程安排', tasks: '学习任务', safety: '安全须知', evaluation: '评价与反思' },
  teacher: { staffing: '带队分工', rollcall: '点名与集合', schedule: '行程安排', guidance: '教学指导', emergency: '应急处置', evaluation: '评价与复盘' },
}
export type StoredInput = { projectId: string; audience: keyof typeof captions; expectedRevision: number; handbookVersion: number }
type Connection = { studyApiBase?: string; fetchImpl?: typeof fetch }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
function reject(): never { throw new Error('项目、手册版本或章节状态不符。请补齐并核对后再制作。') }
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

function requestHeaders() {
  const file = process.env.YX_TENANT_TOKEN_FILE?.trim()
  let token: string | undefined
  try {
    token = file ? readFileSync(file, 'utf8').trim() : process.env.YX_TENANT_TOKEN?.trim()
  } catch {
    throw new Error('手册租户凭据暂时无法读取。')
  }
  if (!token || /\s/.test(token) || (file && !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token))) throw new Error('手册租户凭据缺失或格式错误。')
  return { authorization: 'Bearer ' + token, 'x-yx-actor': 'agent' }
}

// Both renderers receive only the allowlisted view. Never merge user or model supplied fields.
export async function storedSource(args: StoredInput, config: Connection) {
  const { projectId, audience, expectedRevision, handbookVersion } = args
  if (typeof projectId !== 'string' || !/^p_[A-Za-z0-9]{1,40}$/.test(projectId) ||
    (audience !== 'student' && audience !== 'teacher') || !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 1 || !Number.isSafeInteger(handbookVersion) || handbookVersion < 1) reject()
  const keyFile = process.env.YX_HANDBOOK_PRIVATE_KEY_FILE
  if (!keyFile || !isAbsolute(keyFile)) throw new Error('本工作台尚未开通手册文件核验，请联系管理员。')
  const base = (config.studyApiBase ?? process.env.YX_STUDY_API_BASE ?? 'http://127.0.0.1:8896').replace(/\/+$/, '')
  const path = '/api/projects/' + projectId + '/planning/handbooks/' + audience
  const send = config.fetchImpl ?? fetch
  const response = await send(base + path + '/render', { headers: requestHeaders(), redirect:'error', signal:AbortSignal.timeout(30000) })
  if (!response.ok) reject()
  const data: unknown = await response.json()
  if (!record(data) || data.projectId !== projectId || data.audience !== audience || data.revision !== expectedRevision ||
      data.version !== handbookVersion || data.ready !== true || !record(data.chapters) || !Array.isArray(data.keys)) reject()
  const entries = Object.entries(captions[audience])
  const items = data.chapters
  const keys = data.keys
  if (keys.length !== entries.length || Object.keys(items).length !== entries.length) reject()
  const sections = entries.map(([key, heading]) => {
    const item = items[key]
    if (!keys.includes(key) || !record(item) || item.stale !== false || typeof item.content !== 'string' || !item.content.trim()) reject()
    return { key, heading, paragraphs: item.content.split(/\r?\n/).map(line => line.trim()).filter(Boolean) }
  })
  const label = audience === 'student' ? '学生研学手册' : '教师带队手册'
  const theme = record(data.facts) && typeof data.facts.theme === 'string' ? data.facts.theme.trim() : ''
  const title = theme ? theme + ' · ' + label : label
  const pending = '六章版 · 待补：研学地点介绍、每日详案、附录'
  const publish = async (bytes: Buffer, format: 'pdf'|'docx'|'pptx') => {
    const edition = 'v' + handbookVersion + '-r' + expectedRevision + '-' + randomBytes(16).toString('hex')
    const digest = hash(bytes) + '.' + format
    const name = projectId + '-' + audience + '-' + edition + '-' + digest
    const route = path + '/files/' + edition + '/' + digest
    // Rendering can outlive a credential. Sign exactly the header sent on this POST.
    const headers = requestHeaders()
    const signature = sign(null, Buffer.from('yx-book-v1:' + hash(headers.authorization) + ':' + name), readFileSync(keyFile))
    const stored = await send(base + route, { method:'POST', redirect:'error', signal:AbortSignal.timeout(60000),
      headers: { ...headers, 'content-type':'application/json', 'x-yx-handbook-signature':signature.toString('base64url') },
      body: JSON.stringify({ content:bytes.toString('base64') }) })
    if (!stored.ok) throw new Error('手册文件未保存，请核对版本与工作台权限后重试。')
    const check = await send(base + route, { headers: requestHeaders(), redirect:'error', signal:AbortSignal.timeout(60000) })
    if (!check.ok || hash(Buffer.from(await check.arrayBuffer())) !== hash(bytes)) throw new Error('下载核对失败，暂不能登记。')
    return { projectId, audience, type:audience + '_handbook', inputRevision:expectedRevision, handbookVersion, title,
      url:'/study' + route, format }
  }
  return { label, theme, title, pending, sections, publish }
}
