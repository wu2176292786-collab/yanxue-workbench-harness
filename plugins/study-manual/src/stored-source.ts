import { createHash, randomBytes, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export const captions = {
  student: { intro: '课程简介', packing: '行前准备', schedule: '行程安排', tasks: '学习任务', safety: '安全须知', evaluation: '评价与反思' },
  teacher: { staffing: '带队分工', rollcall: '点名与集合', schedule: '行程安排', guidance: '教学指导', emergency: '应急处置', evaluation: '评价与复盘' },
}
export type StoredInput = { projectId: string; audience: keyof typeof captions; expectedRevision: number; handbookVersion: number }
export type StoredFormat = 'docx' | 'pdf'
export type StoredResult = { projectId: string; audience: string; type: string; inputRevision: number; handbookVersion: number; title: string; url: string; format: string }
type Connection = { studyApiBase?: string; fetchImpl?: typeof fetch }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
function reject(): never { throw new Error('项目、手册版本或章节状态不符。请补齐并核对后再制作。') }
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

/**
 * 两条路在代码里显式分叉，不做隐式回退（计划 §5.5）：
 * - 远程（默认）：YX_HANDBOOK_RENDER_BASE 已注入 → 调隔离渲染签名服务（自己拉数据、
 *   自己渲染、只签自己产出的字节；私钥只在服务容器卷里）。
 * - 离线（开发/验收）：YX_HANDBOOK_RENDER_BASE 缺失且 DSH_OFFICE_PYTHON 显式设置 →
 *   旧本地渲染 + 实例私钥签名（scripts/verify-study-handbook-local.mjs 依赖此路径）。
 */
export function remoteRenderBase(): string | undefined {
  const base = process.env.YX_HANDBOOK_RENDER_BASE?.trim()
  return base ? base.replace(/\/+$/, '') : undefined
}
export function offlineLocalMode(): boolean {
  return !remoteRenderBase() && Boolean(process.env.DSH_OFFICE_PYTHON?.trim())
}
function notOpened(): never {
  throw new Error('本工作台尚未开通手册文件核验，请联系管理员。')
}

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

function validateInput(args: StoredInput) {
  const { projectId, audience, expectedRevision, handbookVersion } = args
  if (typeof projectId !== 'string' || !/^p_[A-Za-z0-9]{1,40}$/.test(projectId) ||
    (audience !== 'student' && audience !== 'teacher') || !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 1 || !Number.isSafeInteger(handbookVersion) || handbookVersion < 1) reject()
}

/**
 * 远程路径（默认）：POST $YX_HANDBOOK_RENDER_BASE/render（超时 120s，一次性整体响应）。
 * 成功返回与本地 publish 同形的登记结果；409/403 原文转述给用户；网络失败报
 * 「手册制作服务暂时不可用，请稍后重试」。
 */
export async function storedSourceRemote(args: StoredInput & { format: StoredFormat }, config: Connection): Promise<StoredResult> {
  validateInput(args)
  const base = remoteRenderBase()
  if (!base) notOpened()
  const headers = requestHeaders()
  const send = config.fetchImpl ?? fetch
  let response: Response
  try {
    response = await send(base + '/render', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({ projectId: args.projectId, audience: args.audience, expectedRevision: args.expectedRevision, handbookVersion: args.handbookVersion, format: args.format }),
    })
  } catch {
    throw new Error('手册制作服务暂时不可用，请稍后重试')
  }
  let data: unknown
  try { data = await response.json() } catch { data = undefined }
  if (!response.ok) {
    const message = record(data) && typeof data.message === 'string' && data.message.trim() ? data.message.trim() : ''
    if (response.status === 409 || response.status === 403 || response.status === 404) throw new Error(message || '项目、手册版本或章节状态不符。请补齐并核对后再制作。')
    if (response.status === 422) throw new Error(message || '手册制作参数不正确，请核对后重试。')
    throw new Error(message || '手册制作服务暂时不可用，请稍后重试')
  }
  if (!record(data) || data.ok !== true || typeof data.fileName !== 'string' || typeof data.edition !== 'string' ||
      typeof data.digest !== 'string' || typeof data.title !== 'string' ||
      typeof data.inputRevision !== 'number' || typeof data.handbookVersion !== 'number' ||
      (data.format !== 'docx' && data.format !== 'pdf')) {
    throw new Error('手册制作服务返回了无法识别的结果，请稍后重试。')
  }
  const route = '/api/projects/' + args.projectId + '/planning/handbooks/' + args.audience + '/files/' + data.edition + '/' + data.digest
  return {
    projectId: args.projectId, audience: args.audience, type: args.audience + '_handbook',
    inputRevision: data.inputRevision, handbookVersion: data.handbookVersion, title: data.title,
    url: '/study' + route, format: data.format,
  }
}

/** 离线本地路径：只读后端 allowlisted 视图，实例内渲染 + 实例私钥签名（开发/验收用）。 */
// Both renderers receive only the allowlisted view. Never merge user or model supplied fields.
export async function storedSource(args: StoredInput, config: Connection) {
  const { projectId, audience, expectedRevision, handbookVersion } = args
  validateInput(args)
  if (remoteRenderBase()) notOpened()
  const keyFile = process.env.YX_HANDBOOK_PRIVATE_KEY_FILE
  if (!keyFile || !isAbsolute(keyFile)) notOpened()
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
