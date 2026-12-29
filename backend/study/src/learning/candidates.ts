/** 候选只由外层已核验身份、策略及范围的事务读写。预览不借用事务回滚。 */
import type { ContextKind, ContextStore, Stored } from '../context/store.ts';
import type { LearnCtx } from './ledger.ts';
import { redactPii } from './threats.ts';
import { applyMemoryOps, findUniqueMatch, type MemoryOp } from './memory.ts';
import { applyMethodOp, type MethodOp } from './methods.ts';
import { LearningRefusal, MEMORY_TARGETS, METHOD_NAME_RE, type LedgerEntry, type MemoryRecord, type MemoryTarget, type MethodRecord } from './model.ts';
import { fingerprint, requestIdOf, memoryType, type LearnType } from './policy.ts';

export type CandidateInput =
  | { kind: 'memory'; target: MemoryTarget; ops: MemoryOp[] }
  | { kind: 'method'; op: MethodOp; material?: { source: string; text: string }; readSet?: Set<string> };

export interface CandidateMeta {
  reviewToken: string;
  scope: 'personal' | 'shared';
  allowedTypes: string[];
  source: string;
  operationId: string;
}

type Target = { id: string; version: number } & (
  | { kind: 'learning_memory'; row: Stored<MemoryRecord> | null }
  | { kind: 'learning_method'; row: Stored<MethodRecord> | null }
);

// 撤销新建再同名重建可使版本号回到 1。按固定字段顺序比较，忽略使用计数和 JSONB 键顺序。
function baseFingerprint(target: Target) {
  if (!target.row) return fingerprint(null);
  if (target.kind === 'learning_memory') {
    const { entries, entryIds } = target.row.record;
    return fingerprint([entries, entryIds]);
  }
  return methodFingerprint(target.row.record);
}

function methodFingerprint(m: MethodRecord) {
  return fingerprint([m.createdAt, m.createdBy, m.title, m.description, m.body, m.source,
    m.files.map(f => [f.path, f.content, f.source, f.original])]);
}

async function targetOf(ctx: LearnCtx, input: CandidateInput): Promise<Target> {
  if (input.kind === 'memory') {
    if (!MEMORY_TARGETS.includes(input.target)) throw new LearningRefusal('invalid_args', '无效的记忆类型。');
    const row = await ctx.store.get<MemoryRecord>(ctx.scope, 'learning_memory', input.target);
    return { kind: 'learning_memory', id: input.target, row, version: row?.rev ?? 0 };
  }
  const id = input.op.name;
  if (!id || !METHOD_NAME_RE.test(id)) throw new LearningRefusal('invalid_args', '需要有效的方法名。');
  const row = await ctx.store.get<MethodRecord>(ctx.scope, 'learning_method', id);
  return { kind: 'learning_method', id, row, version: row?.record.version ?? 0 };
}

// apply* 只需一次目标读改写和一条台账。这里不持有真实 store，新增的访问路径默认报错。
function isolatedStore(scope: string, target: Target) {
  const unsupported = (): never => { throw new Error('候选预览只能操作目标快照和临时台账'); };
  const check = (s: string, kind: ContextKind, id: string) => {
    if (s !== scope || kind !== target.kind || id !== target.id) unsupported();
  };
  let row: Stored<unknown> | null = target.row;
  const ledger: LedgerEntry[] = [];
  const store: ContextStore = {
    async get<T>(s: string, kind: ContextKind, id: string) {
      check(s, kind, id);
      return structuredClone(row) as Stored<T> | null;
    },
    async put(s, kind, id, record, expectedRev) {
      if (s === scope && kind === 'learning_ledger' && expectedRev === 0) {
        ledger.push(record as LedgerEntry);
        return 1;
      }
      check(s, kind, id);
      if (expectedRev !== (row?.rev ?? 0)) return null;
      row = { record: structuredClone(record), rev: expectedRev + 1, updatedAt: 0 };
      return row.rev;
    },
    delete: unsupported, list: unsupported, entries: unsupported, scopes: unsupported, transaction: unsupported,
  };
  return { store, ledger };
}

// 用台账中同一条目的前后版本展示整批净差异，省略未变条目和中间草稿。
function batchDiff(entry: LedgerEntry) {
  const before = entry.before as MemoryRecord;
  const after = entry.after as MemoryRecord;
  const old = new Map(before.entryIds!.map((id, i) => [id, before.entries[i]!]));
  const next = new Map(after.entryIds!.map((id, i) => [id, after.entries[i]!]));
  const lines: string[] = [];
  for (const [id, text] of old) {
    if (!next.has(id)) lines.push('移除整条\n' + text);
    else if (next.get(id) !== text) lines.push('原文\n' + text + '\n改为\n' + next.get(id));
  }
  for (const [id, text] of next) if (!old.has(id)) lines.push('新增\n' + text);
  if (!lines.length) throw new LearningRefusal('no_op', '记忆没有变化。');
  return lines.join('\n\n');
}

interface Preview {
  type: LearnType;
  baseVersion: number;
  action: string;
  summary: string;
  content: string;
  editable: boolean;
}

const fileText = (f: MethodRecord['files'][number]) => f.path + (f.source ? '　' + f.source : '') + '\n' + f.content;

export async function previewCandidate(ctx: LearnCtx, input: CandidateInput): Promise<Preview> {
  return previewAt(ctx, input, await targetOf(ctx, input));
}

async function previewAt(ctx: LearnCtx, input: CandidateInput, target: Target): Promise<Preview> {
  const { store, ledger } = isolatedStore(ctx.scope, target);
  const dry: LearnCtx = { ...ctx, preview: true, store };
  if (input.kind === 'memory') {
    const { outcome, ledgerId } = await applyMemoryOps(dry, input.target, input.ops);
    if (!ledgerId) throw new LearningRefusal('no_op', '记忆没有变化。');
    const type = memoryType(input.target);
    const action = input.ops.length === 1 ? input.ops[0]!.action : 'batch';
    const label = type === 'preference' ? '偏好' : '经验';
    const common = { type, baseVersion: target.version, action } as const;
    if (action === 'add') return { ...common, summary: '新增' + label, content: outcome.added[0]!, editable: true };
    if (action === 'remove') return { ...common, summary: '移除整条' + label, content: outcome.removed[0]!, editable: false };
    if (action === 'patch') {
      const { before, after } = outcome.patched[0]!;
      return { ...common, summary: '原' + label + '　' + before + '\n建议改为', content: after, editable: true };
    }
    const content = batchDiff(ledger[0]!);
    return { ...common, summary: '整批更新' + label, content, editable: false };
  } else {
    if (input.material && input.op.action !== 'create') throw new LearningRefusal('invalid_material', '原文只能导入为新方法。');
    const { method, ledgerId, action } = await applyMethodOp(dry, input.op, { material: input.material, readSet: input.readSet });
    if (!method || !ledgerId) throw new LearningRefusal('no_op', '方法没有变化。');
    const common = { type: 'method' as const, baseVersion: target.version, action };
    if (action === 'create') {
      const summary = '新方法「' + method.title + '」 (' + method.name + ')\n' + method.description +
        (method.source ? '\n资料来源　' + method.source : '');
      const content = [method.body, ...method.files.map(fileText)].join('\n\n');
      return { ...common, summary, content, editable: !input.material };
    }
    const before = target.row!.record as MethodRecord;
    if (action !== 'delete' && methodFingerprint(method) === methodFingerprint(before)) {
      throw new LearningRefusal('no_op', '方法内容没有变化。');
    }
    const name = '「' + before.title + '」 (' + before.name + ')';
    if (action === 'delete') {
      const content = [before.description, before.source, before.body, ...before.files.map(fileText)].filter(Boolean).join('\n\n');
      return { ...common, summary: '归档方法' + name, content, editable: false };
    }
    if (action === 'write_file' || action === 'remove_file' || (action === 'patch' && input.op.file_path)) {
      const path = input.op.file_path!;
      const old = before.files.find(f => f.path === path);
      const next = method.files.find(f => f.path === path);
      if (!next) return { ...common, summary: '从' + name + '移除文件', content: fileText(old!), editable: false };
      const summary = [(old ? '更新' : '添加') + name + '的文件 ' + path,
        old && '原文件\n' + fileText(old), next.source && '新文件来源　' + next.source, '建议内容'].filter(Boolean).join('\n');
      return { ...common, summary, content: next.content, editable: true };
    }
    const summary = ['修改方法' + name,
      before.title !== method.title && '新标题　' + method.title,
      before.description !== method.description && '原描述　' + before.description + '\n新描述　' + method.description,
      '原正文', before.body, '建议正文'].filter(Boolean).join('\n');
    return { ...common, summary, content: method.body, editable: true };
  }
}

const KEEP_MS = 7 * 86_400_000;
const statuses = { accept: 'accepted', edit: 'edited', reject: 'rejected', defer: 'deferred' } as const;
const reasons = ['incorrect', 'duplicate', 'scope', 'one_time'] as const;
type Decision = keyof typeof statuses;
type Reason = typeof reasons[number];
type Status = 'pending' | typeof statuses[Decision];
type SavedInput = Extract<CandidateInput, { kind: 'memory' }> |
  (Omit<Extract<CandidateInput, { kind: 'method' }>, 'readSet'> & { readBody: boolean; readFile: boolean });

// readSet 的文件键带 NUL，不能写入 PostgreSQL JSONB。只保存本次目标的两项已读事实。
const fileKey = (op: MethodOp) => op.name + '\u0000' + op.file_path;
function saveInput(input: CandidateInput): SavedInput {
  if (input.kind === 'memory') {
    const ops = input.ops.map(({ action, old_text, content }) => ({ action, old_text, content }));
    return { kind: 'memory', target: input.target, ops };
  }
  const { op, material, readSet } = input;
  const { action, name, title, description, body, old_string, new_string, replace_all, file_path, file_content, source } = op;
  return {
    kind: 'method', op: { action, name, title, description, body, old_string, new_string, replace_all, file_path, file_content, source },
    material: material && { source: material.source, text: material.text },
    readBody: !!name && !!readSet?.has(name), readFile: !!file_path && !!readSet?.has(fileKey(op)),
  };
}

interface Receipt {
  requestId: string;
  signature: string;
  actor: string;
  at: number;
  result: { ok: true; candidateId: string; status: Status; version: number; decision: Decision; ledgerId: string | null };
}

interface Candidate extends Preview {
  id: string;
  scope: CandidateMeta['scope'];
  source: string;
  createdAt: number;
  expiresAt: number;
  version: number;
  status: Status;
  proposer?: string;
  origin: LearnCtx['origin'];
  jobId?: string;
  reviewToken: string;
  signature: string;
  baseFingerprint: string;
  input: SavedInput;
  firstShownAt?: number;
  decidedAt?: number;
  decision?: Decision;
  reason?: Reason;
  receipts: Receipt[];
}

function userOnly(ctx: LearnCtx) {
  if (ctx.actor !== 'user') throw new LearningRefusal('user_only', '请由用户本人核实建议。');
}

function requireAllowed(meta: CandidateMeta, type: LearnType) {
  if (!meta.allowedTypes.includes(type)) throw new LearningRefusal('type_forbidden', '当前授权不包含此类学习内容。');
  if (!meta.reviewToken) throw new LearningRefusal('stale_candidate', '缺少有效的授权版本。');
}

// 人工编辑后也要满足 shareSelected 的可共享条件，不能补入未授权的引用和个人信息。
function checkShared(input: CandidateInput) {
  const text = JSON.stringify(input.kind === 'memory' ? input.ops : input.op);
  if (redactPii(text) !== text) throw new LearningRefusal('forbidden', '共享内容含有个人信息，请先脱敏。');
  if (input.kind === 'method' && (input.material || input.op.file_path || /(?:references|templates)\//.test(input.op.body ?? ''))) {
    throw new LearningRefusal('forbidden', '带原文或引用文件的方法不能直接共享。');
  }
}

const pending = (id: string) => ({ pending: true as const, candidateId: id, message: '有待核实建议，请到企业空间查看。' });

export async function proposeCandidate(ctx: LearnCtx, input: CandidateInput, meta: CandidateMeta) {
  requireAllowed(meta, input.kind === 'memory' ? memoryType(input.target) : 'method');
  if (!meta.operationId?.trim()) throw new LearningRefusal('invalid_args', '需要操作编号。');
  if (meta.scope === 'shared' && !ctx.principal) throw new LearningRefusal('forbidden', '共享建议需要已核实的提议人。');
  if (meta.scope === 'shared') checkShared(input);
  const id = (meta.scope === 'shared' ? 'sc_' : 'ca_') + fingerprint([ctx.scope, meta.operationId]).slice(0, 32);
  const saved = saveInput(input);
  const signature = fingerprint([ctx.principal, ctx.origin, ctx.jobId, meta.reviewToken, saved]);
  const prior = await ctx.store.get<Candidate>(ctx.scope, 'learning_candidate', id);
  if (prior) {
    if (prior.record.signature !== signature) throw new LearningRefusal('revision_conflict', '此操作编号已用于其他建议。');
    return pending(id);
  }
  const target = await targetOf(ctx, input);
  const preview = await previewAt(ctx, input, target);
  const createdAt = ctx.now();
  const item: Candidate = {
    ...preview, id, version: 1, status: 'pending', scope: meta.scope, source: meta.source,
    createdAt, expiresAt: createdAt + KEEP_MS, proposer: ctx.principal, origin: ctx.origin, jobId: ctx.jobId,
    reviewToken: meta.reviewToken, signature, baseFingerprint: baseFingerprint(target), input: saved, receipts: [],
  };
  if (await ctx.store.put(ctx.scope, 'learning_candidate', id, item, 0) === null) {
    const concurrent = await ctx.store.get<Candidate>(ctx.scope, 'learning_candidate', id);
    if (concurrent?.record.signature !== signature) throw new LearningRefusal('revision_conflict', '操作编号冲突。');
  }
  return pending(id);
}

const visible = (ctx: LearnCtx, c: Candidate) => c.scope === 'shared' || (c.scope === 'personal' && c.proposer === ctx.principal);
const open = (c: Candidate) => c.status === 'pending' || c.status === 'deferred';
function publicView(c: Candidate) {
  const { id, version, baseVersion, type, action, summary, content, editable, source, createdAt, expiresAt, status, scope } = c;
  return { id, version, baseVersion, type, action, summary, content, editable, source, createdAt, expiresAt, status, scope };
}

async function save(ctx: LearnCtx, item: Candidate, rev: number) {
  if (await ctx.store.put(ctx.scope, 'learning_candidate', item.id, item, rev) === null) {
    throw new LearningRefusal('candidate_conflict', '建议已变化，请刷新后核实。');
  }
}

async function shown(ctx: LearnCtx, row: Stored<Candidate>, now: number) {
  if (row.record.firstShownAt === undefined) await save(ctx, { ...row.record, firstShownAt: now }, row.rev);
}

/** 合并多个范围后分页时，列表传 markShown:false，仅为最终返回的行调用此函数。 */
export async function markCandidateShown(ctx: LearnCtx, id: string) {
  userOnly(ctx);
  const row = await ctx.store.get<Candidate>(ctx.scope, 'learning_candidate', id);
  const now = ctx.now();
  if (row && row.record.id === id && visible(ctx, row.record) && open(row.record) && row.record.expiresAt > now) await shown(ctx, row, now);
}

export async function listCandidates(ctx: LearnCtx, options: { markShown?: boolean } = {}) {
  userOnly(ctx);
  const rows = await ctx.store.entries<Candidate>(ctx.scope, 'learning_candidate');
  const now = ctx.now();
  const result = [];
  for (const row of rows) {
    const c = row.record;
    if (row.id !== c.id || !visible(ctx, c) || !open(c) || c.expiresAt <= now) continue;
    if (options.markShown !== false) await shown(ctx, row, now);
    result.push(publicView(c));
  }
  return result.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

function decisionOf(body: Record<string, unknown>) {
  const requestId = requestIdOf(body.requestId);
  const { decision, content, reason, version, baseVersion } = body;
  if (typeof decision !== 'string' || !Object.hasOwn(statuses, decision) ||
      !Number.isSafeInteger(version) || !Number.isSafeInteger(baseVersion) ||
      (decision === 'edit' ? typeof content !== 'string' || !content.trim() : content !== undefined) ||
      (reason !== undefined && (decision !== 'reject' || !reasons.includes(reason as Reason))) ||
      Object.keys(body).some(k => !['requestId', 'decision', 'version', 'baseVersion', 'content', 'reason'].includes(k))) {
    throw new LearningRefusal('invalid_args', '请核对建议版本、处理方式、修改内容及拒绝原因。');
  }
  return { requestId, decision: decision as Decision, reason: reason as Reason | undefined,
    signature: fingerprint([version, baseVersion, decision, content, reason]) };
}

function restoreInput(c: Candidate): CandidateInput {
  const input = c.input;
  if (input.kind === 'memory') return input;
  const { op, material, readBody, readFile } = input;
  const readSet = new Set<string>();
  if (readBody) readSet.add(op.name!);
  if (readFile) readSet.add(fileKey(op));
  return { kind: 'method', op, material, readSet };
}

function editInput(c: Candidate, input: CandidateInput, content: string, target: Target): CandidateInput {
  if (!c.editable || c.content === content) throw new LearningRefusal('invalid_args', '此建议不可修改或内容没有变化。');
  if (input.kind === 'memory') {
    const op = input.ops[0]!;
    if (op.action === 'add') return { ...input, ops: [{ action: 'add', content }] };
    const entries = (target.row!.record as MemoryRecord).entries;
    const { index } = findUniqueMatch(entries, op.old_text!);
    if (index === null) throw new LearningRefusal('candidate_conflict', '原条目已变化，请重新核实。');
    return { ...input, ops: [{ action: 'patch', old_text: entries[index], content }] };
  }
  const op = input.op;
  if (op.action === 'write_file') return { ...input, op: { ...op, file_content: content } };
  if (op.action === 'patch') {
    const before = target.row!.record as MethodRecord;
    const old = op.file_path ? before.files.find(f => f.path === op.file_path)?.content : before.body;
    return { ...input, op: { ...op, old_string: old, new_string: content, replace_all: false } };
  }
  return { ...input, op: { ...op, body: content } };
}

// 冲突最多回显同一目标的相关内容，其他条目、方法文件和审核元数据不进入错误响应。
function currentContent(target: Target, input: CandidateInput) {
  if (!target.row) return null;
  if (target.kind === 'learning_method' && input.kind === 'method') {
    const method = target.row.record;
    const path = input.op.file_path;
    return path ? method.files.find(f => f.path === path)?.content ?? null : method.body;
  }
  if (target.kind === 'learning_memory' && input.kind === 'memory') {
    const { entries } = target.row.record;
    const matches = input.ops.flatMap(op => {
      const text = op.action === 'add' ? op.content : op.old_text;
      const index = text && findUniqueMatch(entries, text).index;
      return typeof index === 'number' ? [entries[index]] : [];
    });
    return matches.length ? matches.join('\n') : null;
  }
  return null;
}

async function accept(ctx: LearnCtx, c: Candidate, meta: CandidateMeta, content?: string) {
  requireAllowed(meta, c.type);
  if (meta.reviewToken !== c.reviewToken) throw new LearningRefusal('stale_candidate', '授权或成员身份已变化，不能采纳旧建议。');
  const input = restoreInput(c);
  const target = await targetOf(ctx, input);
  if (target.version !== c.baseVersion || baseFingerprint(target) !== c.baseFingerprint) {
    throw new LearningRefusal('candidate_conflict', '原内容已变化，请核对最新版本。', {
      currentVersion: target.version, currentContent: currentContent(target, input), proposedContent: content ?? c.content,
    });
  }
  const proposal = content === undefined ? input : editInput(c, input, content, target);
  if (c.scope === 'shared') checkShared(proposal);
  // 保留建议的来源及先读后写约束，台账操作者仍为审核人。
  const write = { ...ctx, origin: c.origin, jobId: c.jobId };
  await previewAt(write, proposal, target);
  const result = proposal.kind === 'memory'
    ? await applyMemoryOps(write, proposal.target, proposal.ops)
    : await applyMethodOp(write, proposal.op, { readSet: proposal.readSet, material: proposal.material });
  return result.ledgerId;
}

/** 与权限重验、正式写入和台账同在调用者的事务中。任何冲突都必须向外抛出。 */
export async function decideCandidate(ctx: LearnCtx, id: string, body: Record<string, unknown>, meta: CandidateMeta) {
  userOnly(ctx);
  const row = await ctx.store.get<Candidate>(ctx.scope, 'learning_candidate', id);
  const c = row?.record;
  if (!row || !c || c.id !== id || c.scope !== meta.scope || !visible(ctx, c)) {
    throw new LearningRefusal('candidate_not_found', '找不到该建议。');
  }
  const { requestId, decision, reason, signature } = decisionOf(body);
  const actor = ctx.principal ?? ctx.scope;
  const receipt = c.receipts.find(r => r.requestId === requestId && r.actor === actor);
  if (receipt) {
    if (receipt.signature !== signature) throw new LearningRefusal('candidate_conflict', '此请求编号已用于其他处理。');
    return receipt.result;
  }
  const at = ctx.now();
  if (c.expiresAt <= at) throw new LearningRefusal('candidate_expired', '该建议已过期。');
  if (!open(c) || body.version !== c.version || body.baseVersion !== c.baseVersion ||
      (decision === 'defer' && c.status === 'deferred')) {
    throw new LearningRefusal('candidate_conflict', '建议版本已变化或已经处理，请刷新后核实。');
  }
  const ledgerId = decision === 'accept' || decision === 'edit' ? await accept(ctx, c, meta, body.content as string | undefined) : null;
  const status = statuses[decision];
  const version = c.version + 1;
  const result = { ok: true as const, candidateId: id, status, version, decision, ledgerId };
  await save(ctx, { ...c, status, version, decision, reason, decidedAt: at,
    receipts: [...c.receipts, { requestId, actor, signature, at, result }] }, row.rev);
  return result;
}
