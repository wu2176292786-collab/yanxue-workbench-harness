/**
 * 团单状态机与存储。
 *
 * 一个团 = 一个 JSON 文件 + 一个文件目录。流程规则全部在这里：
 *   - 团单没锁定，不能出任何文件；
 *   - 团单锁定后改动，引用了被改字段的文件自动变成「需重出」；
 *   - 文件过质量门才落盘；需审核的文件要用户批准才算定稿；
 *   - 「下一步做什么」由 nextStep() 算出来，不由模型决定。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIEF_FIELDS, CLIENT_TYPES, DOCUMENTS, DOC_BY_KEY, PACKAGES, documentsFor } from './catalog.js'
import { checkDocument, endDate } from './gates.js'

export class TripError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'TripError'
    this.code = code
    this.details = details
  }
}

const DONE = new Set(['ready', 'approved'])
export const STATUS_LABEL = { todo: '未开始', ready: '已完成', awaiting_review: '待你审核', approved: '已审核定稿', stale: '团单已改，需重出' }

/** 把模型传来的字段整理成团单值；类型不对的字段报错，不悄悄丢弃。 */
export function normalizeBrief(patch) {
  const values = {}
  const errors = []
  for (const [key, raw] of Object.entries(patch ?? {})) {
    const field = BRIEF_FIELDS[key]
    if (!field) { errors.push(`团单没有「${key}」这个字段。可用字段：${Object.keys(BRIEF_FIELDS).join('、')}`); continue }
    if (raw === null || raw === undefined || raw === '') { values[key] = null; continue }
    if (field.type === 'integer') {
      const n = Number(raw)
      if (!Number.isInteger(n) || n <= 0) errors.push(`「${field.label}」要填正整数，收到的是：${raw}`)
      else values[key] = n
    } else if (field.type === 'boolean') {
      if (typeof raw !== 'boolean') errors.push(`「${field.label}」要填 true 或 false。`)
      else values[key] = raw
    } else if (field.type === 'date') {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw))
      const ok = m && !Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) && new Date(`${raw}T00:00:00Z`).toISOString().startsWith(String(raw))
      if (!ok) errors.push(`「${field.label}」格式要是 YYYY-MM-DD，收到的是：${raw}`)
      else values[key] = String(raw)
    } else if (field.enum) {
      if (!field.enum.includes(raw)) errors.push(`「${field.label}」只能是：${field.enum.map((v) => `${v}（${CLIENT_TYPES[v]}）`).join('、')}`)
      else values[key] = raw
    } else {
      values[key] = String(raw).trim()
    }
  }
  return { values, errors }
}

/** 带默认推断的团单：过夜默认按天数判断，投标默认否。 */
export function effectiveBrief(brief) {
  return {
    ...brief,
    overnight: brief.overnight ?? (brief.days ? brief.days > 1 : undefined),
    bidding: brief.bidding ?? false,
    endDate: endDate(brief),
  }
}

export function missingCore(brief) {
  return Object.entries(BRIEF_FIELDS)
    .filter(([key, field]) => field.core && (brief[key] === undefined || brief[key] === null))
    .map(([key, field]) => ({ key, label: field.label }))
}

export function createTripStore(dataDir) {
  const tripFile = (id) => join(dataDir, id, 'trip.json')
  const safeId = (id) => {
    if (!/^trip-[0-9]{8}-[0-9a-f]{6}$/.test(String(id))) throw new TripError('trip_not_found', `没有这个团：${id}`)
    return String(id)
  }

  const save = (trip) => {
    trip.updatedAt = new Date().toISOString()
    mkdirSync(join(dataDir, trip.id, 'docs'), { recursive: true })
    const tmp = `${tripFile(trip.id)}.tmp`
    writeFileSync(tmp, JSON.stringify(trip, null, 2))
    renameSync(tmp, tripFile(trip.id))
    return trip
  }

  const get = (id) => {
    const path = tripFile(safeId(id))
    if (!existsSync(path)) throw new TripError('trip_not_found', `没有这个团：${id}`)
    return JSON.parse(readFileSync(path, 'utf8'))
  }

  const list = () => {
    if (!existsSync(dataDir)) return []
    const trips = []
    for (const entry of readdirSync(dataDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !existsSync(tripFile(entry.name))) continue
      try { trips.push(JSON.parse(readFileSync(tripFile(entry.name), 'utf8'))) } catch (damaged) { void damaged /* 损坏的团单跳过，不影响其他团 */ }
    }
    return trips.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /** 不传 id 时取最近操作的团；一个都没有就报错，让模型先建团。 */
  const resolve = (id) => {
    if (id) return get(id)
    const [latest] = list()
    if (!latest) throw new TripError('no_trip', '还没有任何团单。先用 study_trip_open 建一张。')
    return latest
  }

  const create = (patch) => {
    const { values, errors } = normalizeBrief(patch)
    if (errors.length) throw new TripError('invalid_brief', errors.join('\n'), { errors })
    const now = new Date()
    const day = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    const trip = {
      id: `trip-${day}-${randomBytes(3).toString('hex')}`,
      createdAt: now.toISOString(), updatedAt: now.toISOString(),
      brief: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)),
      locked: false, lockedAt: null, revision: 1, activePackage: null, docs: {}, history: [],
    }
    return save(trip)
  }

  /** 改团单。锁定后的改动必须走 revise（上层会要求用户批准），并把受影响文件标记为需重出。 */
  const update = (trip, patch, { revise = false } = {}) => {
    if (trip.locked && !revise) throw new TripError('brief_locked', '团单已锁定。要改已锁定的信息，请用 study_trip_revise_brief（需要用户确认）。')
    const { values, errors } = normalizeBrief(patch)
    if (errors.length) throw new TripError('invalid_brief', errors.join('\n'), { errors })
    const changed = []
    for (const [key, value] of Object.entries(values)) {
      const before = trip.brief[key] ?? null
      if (before === value) continue
      if (value === null) delete trip.brief[key]; else trip.brief[key] = value
      changed.push(key)
    }
    const stale = []
    if (trip.locked && changed.length) {
      const still = missingCore(trip.brief)
      if (still.length) throw new TripError('invalid_brief', `已锁定的团单不能清空必填信息：${still.map((f) => f.label).join('、')}`)
      trip.revision += 1
      const brief = effectiveBrief(trip.brief)
      for (const [key, state] of Object.entries(trip.docs)) {
        const doc = DOC_BY_KEY.get(key)
        if (!doc || state.status === 'todo' || state.status === 'stale') continue
        const affected = !doc.applies(brief) || (doc.facts ?? []).some((f) => changed.includes(f)) || (changed.includes('days') && (doc.facts ?? []).includes('startDate'))
        if (affected) { state.status = 'stale'; state.staleReason = changed.map((k) => BRIEF_FIELDS[k].label).join('、'); stale.push(key) }
      }
      trip.history.push({ at: new Date().toISOString(), event: 'revise', changed, stale })
    }
    save(trip)
    return { changed, stale }
  }

  const lock = (trip) => {
    const missing = missingCore(trip.brief)
    if (missing.length) throw new TripError('brief_incomplete', `团单还缺：${missing.map((f) => f.label).join('、')}。补全后才能锁定。`, { missing })
    if (!trip.locked) {
      trip.locked = true
      trip.lockedAt = new Date().toISOString()
      trip.history.push({ at: trip.lockedAt, event: 'lock' })
      save(trip)
    }
    return trip
  }

  const requireDoc = (trip, key) => {
    const doc = DOC_BY_KEY.get(key)
    if (!doc) throw new TripError('unknown_document', `没有「${key}」这种文件。可用：${DOCUMENTS.map((d) => d.key).join('、')}`)
    if (!trip.locked) throw new TripError('brief_not_locked', '团单还没锁定，不能出文件。先让用户核对团单并锁定。')
    if (!doc.applies(effectiveBrief(trip.brief))) throw new TripError('document_not_applicable', `这个团不需要「${doc.title}」（由客户类型/是否投标决定）。`)
    return doc
  }

  /** 提交一份文件：过质量门才落盘。 */
  const submit = (trip, key, markdown) => {
    const doc = requireDoc(trip, key)
    if (doc.external) throw new TripError('external_document', `「${doc.title}」不是文字文件，不需要提交正文。请按这份文件在文件包清单里的制作方式做好成品，再登记。`)
    const result = checkDocument(doc, effectiveBrief(trip.brief), markdown)
    if (!result.ok) {
      // 收敛机制（2026-12-09）：连续打回会烧掉大量 token（云上实测五轮烧穿日预算）。
      // 第 2 次失败起，错误文案强制 Agent 停下来问用户，而不是继续换姿势重试。
      trip.gateFailures = trip.gateFailures || {}
      trip.gateFailures[key] = (trip.gateFailures[key] || 0) + 1
      save(trip)
      const n = trip.gateFailures[key]
      const base = `「${doc.title}」没通过检查，未保存。需要修改：\n- ${result.issues.join('\n- ')}`
      const message = n >= 2
        ? `⚠️ 这份文件已连续 ${n} 次没通过检查。不要再直接重新提交——先把下面这些没通过的原因逐条原样转告用户，说明你打算怎么改，问用户：1) 按修改意见再试一次；2) 提供缺失的信息；3) 放宽某条要求；4) 跳过这份文件。等用户选了再做。继续盲目重试只会浪费用户的积分。\n\n${base}`
        : base
      throw new TripError('quality_gate', message, { issues: result.issues, consecutiveFailures: n })
    }
    if (trip.gateFailures && trip.gateFailures[key]) delete trip.gateFailures[key]
    mkdirSync(join(dataDir, trip.id, 'docs'), { recursive: true })
    writeFileSync(join(dataDir, trip.id, 'docs', `${key}.md`), String(markdown))
    trip.docs[key] = {
      status: doc.review ? 'awaiting_review' : 'ready',
      revision: trip.revision, chars: result.stats.chars, warnings: result.warnings,
      submittedAt: new Date().toISOString(),
    }
    trip.activePackage = doc.pkg
    save(trip)
    return { doc, state: trip.docs[key], warnings: result.warnings }
  }

  const approve = (trip, key) => {
    const doc = requireDoc(trip, key)
    const state = trip.docs[key]
    if (!state || state.status !== 'awaiting_review') throw new TripError('nothing_to_approve', `「${doc.title}」现在不在待审核状态。`)
    state.status = 'approved'
    state.approvedAt = new Date().toISOString()
    trip.history.push({ at: state.approvedAt, event: 'approve', key })
    save(trip)
    return { doc, state }
  }

  /** 登记由其他工具产出的成品（手册、物料）。必须带证据，不能只说「做好了」。 */
  const recordExternal = (trip, key, reference, note) => {
    const doc = requireDoc(trip, key)
    if (!doc.external) throw new TripError('not_external', `「${doc.title}」要用 study_trip_submit_document 提交正文。`)
    const ref = String(reference ?? '').trim()
    if (!/^(\/|https?:\/\/)\S+/.test(ref) && !/^[\w-]{6,}$/.test(ref)) {
      throw new TripError('missing_evidence', `登记「${doc.title}」需要真实的下载链接或素材编号（assetId），不能只写说明文字。`)
    }
    const items = trip.docs[key]?.items ?? []
    const verification = /^(?:a_[0-9a-f-]{36}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(ref) ? { verified: false } : {}
    if (verification.verified === false) trip.history.push({ at: new Date().toISOString(), event: 'record_external', key, reference: ref, ...verification })
    items.push({ reference: ref, ...verification, note: note ? String(note).slice(0, 200) : null, at: new Date().toISOString() })
    trip.docs[key] = { status: 'ready', revision: trip.revision, items, submittedAt: new Date().toISOString() }
    trip.activePackage = doc.pkg
    save(trip)
    return { doc, state: trip.docs[key], ...verification }
  }

  const setActivePackage = (trip, pkg) => {
    if (!PACKAGES[pkg]) throw new TripError('unknown_package', `没有「${pkg}」这个文件包。可用：${Object.keys(PACKAGES).join('、')}`)
    if (!trip.locked) throw new TripError('brief_not_locked', '团单还没锁定，不能开始做文件包。先让用户核对团单并锁定。')
    trip.activePackage = pkg
    save(trip)
    return trip
  }

  const readDocument = (trip, key) => {
    const path = join(dataDir, trip.id, 'docs', `${key}.md`)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }

  return { dataDir, create, get, list, resolve, save, update, lock, submit, approve, recordExternal, setActivePackage, readDocument }
}

/** 一个包里每份文件的状态。 */
export function packageProgress(trip, pkg) {
  const docs = documentsFor(effectiveBrief(trip.brief), pkg).map((doc) => {
    const state = trip.docs[doc.key]
    const status = state?.status ?? 'todo'
    return {
      key: doc.key, title: doc.title, status, statusLabel: STATUS_LABEL[status],
      needsReview: Boolean(doc.review), external: doc.external ?? null,
      ...(state?.staleReason && status === 'stale' ? { staleReason: state.staleReason } : {}),
      ...(state?.warnings?.length ? { warnings: state.warnings } : {}),
      ...(state?.items ? { items: state.items } : {}),
      ...(state && !doc.external && status !== 'todo' ? { url: `/study-trip/files/${trip.id}/${doc.key}.html` } : {}),
    }
  })
  return { package: pkg, title: PACKAGES[pkg].title, goal: PACKAGES[pkg].goal, when: PACKAGES[pkg].when, done: docs.filter((d) => DONE.has(d.status)).length, total: docs.length, docs }
}

/** 下一步该做什么。模型照这个做，不自己排顺序。 */
export function nextStep(trip) {
  if (!trip.locked) {
    const missing = missingCore(trip.brief)
    if (missing.length) {
      return { action: 'ask_user', message: `团单还缺 ${missing.length} 项必填信息。一次性问用户：${missing.map((f) => f.label).join('、')}。用户已经说过的不要再问；问到后用 study_trip_update_brief 补上。` }
    }
    return { action: 'confirm_brief', message: '必填信息齐了。把团单逐项复述给用户核对（包括客户类型、是否过夜、是否投标），用户确认无误后调用 study_trip_lock_brief。不要替用户确认。' }
  }
  if (!trip.activePackage) {
    return { action: 'choose_package', message: `团单已锁定。问用户现在到哪一步了：${Object.entries(PACKAGES).map(([k, p]) => `${p.title}（${p.goal}）`).join('；')}。用户选定后调用 study_trip_package_plan。` }
  }
  const progress = packageProgress(trip, trip.activePackage)
  const todo = progress.docs.find((d) => d.status === 'todo' || d.status === 'stale')
  if (todo) {
    const doc = DOC_BY_KEY.get(todo.key)
    return { action: 'write_document', document: todo.key, message: `${todo.status === 'stale' ? `团单改过（${todo.staleReason}），需要重出` : '下一份'}：「${todo.title}」。${doc.brief}` }
  }
  const review = progress.docs.filter((d) => d.status === 'awaiting_review')
  if (review.length) {
    return { action: 'await_review', message: `「${progress.title}」的文件都写好了，其中 ${review.map((d) => `「${d.title}」`).join('、')} 需要用户本人审核。把链接给用户，请他看完后明确说通过还是要改；通过才调用 study_trip_approve_document，要改就按意见重写再提交。在此之前不要说这些文件已定稿。` }
  }
  const order = Object.keys(PACKAGES)
  const rest = order.filter((pkg) => { const p = packageProgress(trip, pkg); return p.done < p.total })
  return { action: 'package_done', message: `「${progress.title}」全部完成。${rest.length ? `还没做完的包：${rest.map((k) => PACKAGES[k].title).join('、')}。问用户接下来要不要做。` : '四个文件包都已完成。'}` }
}

/** 给模型和界面看的团状态。 */
export function tripView(trip) {
  const brief = effectiveBrief(trip.brief)
  return {
    tripId: trip.id, locked: trip.locked, revision: trip.revision,
    brief: Object.fromEntries(Object.entries(BRIEF_FIELDS).map(([key, field]) => [key, { label: field.label, value: brief[key] ?? null }]).concat([['endDate', { label: '结束日期', value: brief.endDate }]])),
    missing: missingCore(trip.brief).map((f) => f.label),
    activePackage: trip.activePackage,
    packages: trip.locked ? Object.keys(PACKAGES).map((pkg) => packageProgress(trip, pkg)) : [],
    next: nextStep(trip),
  }
}
