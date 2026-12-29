/** 个人清除同时覆盖该成员在对应企业尚未发布的提议。路由持锁时用 defer 冻结，外层提交后再 resumePurge。 */
import { randomUUID } from 'node:crypto';
import type { ContextKind } from '../context/store.ts';
import { DIRECTORY, sharedScope } from './identity.ts';
import { mutate, type LearnCtx } from './ledger.ts';
import { LearningRefusal, type LearningSettings, type ReviewJob } from './model.ts';
import { fingerprint, requestIdOf } from './policy.ts';
import { invalidateLearning, readSettings, setEnabled } from './settings.ts';

type Scope = 'personal' | 'shared';
type Counts = Record<string, number>;
export interface PurgeReceipt { id: string; status: 'completed' | 'pending' | 'failed'; counts: Counts }
interface Preview { binding: string; version: string; expiresAt: number }
interface Job extends PurgeReceipt { erased?: boolean }
interface Options { defer?: boolean }
const PREVIEW_MS = 5 * 60_000;
const KEEP_MS = 30 * 86_400_000; // 与 review.ts 的复盘保留期一致。
const COMPACT = 'sweep_compact';
const conflict = () => new LearningRefusal('purge_conflict', '清除请求或数据已变化，请重新预览。');
const missing = () => new LearningRefusal('purge_not_found', '找不到该清除请求。');
// 每段保留 128 位，最长回执编号 88 字符（含 16 位 epoch），适配 Fastify 默认上限。
const key = (...parts: unknown[]) => Buffer.from(fingerprint(parts), 'hex').subarray(0, 16).toString('base64url');
const prefix = (c: LearnCtx) => 'pg_' + key(c.scope) + '_';
const receipt = ({id, status, counts}: Job): PurgeReceipt => ({id, status, counts});
async function jobs(c: LearnCtx) {
  const start = prefix(c);
  return (await c.store.entries<Job>(c.scope, 'learning_purge')).filter(r => r.id.startsWith(start));
}
export async function hasPendingPurge(c: LearnCtx) {
  return (await jobs(c)).some(r => r.record.status !== 'completed');
}

/** 历史退出和离线重放没有可靠的当前成员关系，归属只取自服务端解析的个人库地址。 */
function personalOwner(scope: string) {
  if (scope.startsWith('tenant:') && scope.length > 'tenant:'.length) return {org: scope, principal: scope};
  const parts = scope.split('/');
  if (parts.length !== 3 || parts[0] !== 'learning:personal' || !parts[1] || !parts[2]) return;
  try {
    return {org: decodeURIComponent(parts[1]), principal: decodeURIComponent(parts[2])};
  } catch { return; }
}

export function relatedSharedScope(scope: string): string | undefined {
  const owner = personalOwner(scope);
  return owner && sharedScope(owner.org);
}

function transaction<T>(c: LearnCtx, run: () => Promise<T>): Promise<T> {
  const shared = relatedSharedScope(c.scope);
  return c.store.transaction(c.scope, run, shared ? [shared] : []);
}

const kinds = {
  learning_memory: 'memory', learning_method: 'methods', learning_candidate: 'candidates',
  learning_review: 'reviews', learning_queue: 'queue', learning_ledger: 'ledger',
  learning_consent: 'consent', learning_event: 'events', learning_receipt: 'receipts',
} as const;
type Target = { scope: string; kind: ContextKind; id: string };
type Item = { scope?: string; entries?: unknown[]; files?: unknown[]; digest?: string; lines?: string[]; notified?: boolean };

async function pointers(c: LearnCtx) {
  const rows = await c.store.entries<{scope: string; jobId: string}>(DIRECTORY, 'learning_queue');
  return rows.filter(r => r.record.scope === c.scope);
}

// 企业库中只有本人尚未发布的候选随个人清除。兼容缺少 scope 标记的旧行，
// 不读共享台账、正式条目或其他企业。已采纳、修改后采纳的资产归企业。
async function unpublished(c: LearnCtx) {
  const owner = personalOwner(c.scope);
  if (!owner) return [];
  const scope = sharedScope(owner.org);
  const rows = await c.store.entries<{scope?: Scope; proposer?: string; status?: string}>(scope, 'learning_candidate');
  return rows.filter(({record}) => record.proposer === owner.principal &&
    (record.scope === 'shared' || record.scope === undefined) && record.status !== 'accepted' && record.status !== 'edited')
    .map(row => ({...row, scope}));
}

/** 按存储主键清除，覆盖已归档方法、无主队列指针及旧格式记录。管理审计与学习内容分开。 */
async function inventory(c: LearnCtx, snapshot = false) {
  const targets: Target[] = [];
  const counts: Counts = { files: 0, digests: 0, notices: 0 };
  const versions: string[] = [];
  for (const kind of Object.keys(kinds) as (keyof typeof kinds)[]) {
    const rows = kind === 'learning_queue' ? await pointers(c) : await c.store.entries<Item>(c.scope, kind);
    const name = kinds[kind];
    counts[name] = 0;
    for (const { id, rev, updatedAt, record } of rows) {
      if (kind === 'learning_receipt' && id.startsWith('admin:')) continue;
      targets.push({scope: kind === 'learning_queue' ? DIRECTORY : c.scope, kind, id});
      const item: Item = record;
      counts[name] += kind === 'learning_memory' && Array.isArray(item.entries) ? item.entries.length : 1;
      if (kind === 'learning_method' && Array.isArray(item.files)) counts.files! += item.files.length;
      if (kind === 'learning_review') {
        if (item.digest) counts.digests!++;
        if (item.lines?.length && !item.notified) counts.notices!++;
      }
      // 删除后同一主键的 rev 可能从 1 开始，同毫秒重建也必须使预览失效。
      if (snapshot) versions.push(fingerprint([kind, id, rev, updatedAt, record]));
    }
  }
  // 同一候选编号可以同时出现在两个库中，版本摘要必须区分存储地址。
  for (const {scope, id, rev, updatedAt, record} of await unpublished(c)) {
    targets.push({scope, kind: 'learning_candidate', id});
    counts.candidates!++;
    if (snapshot) versions.push(fingerprint([scope, 'learning_candidate', id, rev, updatedAt, record]));
  }
  const settings = snapshot ? await c.store.get(c.scope, 'learning_settings', 'settings') : null;
  return { targets, counts, version: fingerprint([settings, versions.sort()]) };
}

function binding(c: LearnCtx, scope: unknown) {
  if (scope !== 'personal' && scope !== 'shared') throw new LearningRefusal('invalid_args', '请选择清除范围。');
  if (!c.principal && scope === 'shared') throw new LearningRefusal('forbidden', '缺少共享库操作人。');
  return key(c.scope, c.principal ?? c.scope, scope);
}

async function put(c: LearnCtx, id: string, record: Preview | Job, rev: number) {
  if (await c.store.put(c.scope, 'learning_purge', id, record, rev) === null) throw conflict();
}

export async function previewPurge(c: LearnCtx, scope: Scope) {
  return transaction(c, async () => {
    const owner = binding(c, scope);
    if (await hasPendingPurge(c)) throw conflict();
    const {counts, version} = await inventory(c, true);
    const previewId = 'pv_' + randomUUID();
    const expiresAt = c.now() + PREVIEW_MS;
    await put(c, previewId, { binding: owner, version, expiresAt }, 0);
    return {previewId, counts, expiresAt};
  });
}

async function freeze(c: LearnCtx, restoreEpoch?: number) {
  await setEnabled(c, false);
  await invalidateLearning(c);
  for (const {id} of await c.store.entries(c.scope, 'learning_consent')) await c.store.delete(c.scope, 'learning_consent', id);
  for (const {id} of await c.store.entries(c.scope, 'learning_purge')) {
    if (id.startsWith('pv_') || id === COMPACT) await c.store.delete(c.scope, 'learning_purge', id);
  }
  // 与台账写入一样切换内容版本，旧缓存不再命中。保留日计数，避免清除重置当日上限。
  const {after} = await mutate<LearningSettings>(c.store, c.scope, 'learning_settings', 'settings', row => {
    if (!row || row.enabled || !row.epoch || !Number.isSafeInteger(row.epoch)) throw conflict();
    const epoch = restoreEpoch ?? row.epoch;
    if (epoch < row.epoch) throw conflict();
    return {...row, epoch, contentRevision: 'purge_' + epoch};
  });
  if ((await c.store.list(c.scope, 'learning_consent')).length) throw conflict();
  return after!.epoch!;
}

async function start(c: LearnCtx, requestId: string, options: Options, preview?: {id: string; binding: string}) {
  const request = prefix(c) + key(preview ? 'confirm' : 'exit', requestId) + '_';
  const bound = request + key(preview?.binding, preview?.id) + '_';
  const result = await transaction(c, async () => {
    const rows = await jobs(c);
    const prior = rows.find(row => row.id.startsWith(request));
    if (prior) {
      if (!prior.id.startsWith(bound)) throw conflict();
      return receipt(prior.record);
    }
    const active = rows.find(row => row.record.status !== 'completed');
    if (active) {
      if (preview) throw conflict();
      // 账号退出与本人清除相撞时复用冻结世代。为退出请求单独留号，避免延迟重放触发第二轮清除。
      const job = {...active.record, id: bound + epochOf(active.id)};
      await put(c, job.id, job, 0);
      return receipt(job);
    }
    const saved = preview && await c.store.get<Preview>(c.scope, 'learning_purge', preview.id);
    if (preview && saved?.record.binding !== preview.binding) throw missing();
    const {counts, version} = await inventory(c, !!preview);
    if (saved) {
      if (saved.record.expiresAt <= c.now()) throw new LearningRefusal('purge_expired', '清除预览已过期，请重新预览。');
      if (saved.record.version !== version) throw conflict();
    }
    const epoch = await freeze(c);
    const job: Job = { id: bound + epoch, counts, status: 'pending' };
    await put(c, job.id, job, 0);
    return job;
  });
  return options.defer || result.status === 'completed' ? result : resumePurge(c, result.id);
}

export async function confirmPurge(c: LearnCtx, body: Record<string,unknown>, options: Options = {}) {
  if (body.confirm !== true || typeof body.previewId !== 'string' || !/^pv_[0-9a-f-]{36}$/.test(body.previewId)) {
    throw new LearningRefusal('invalid_args', '请预览并明确确认清除。');
  }
  return start(c, requestIdOf(body.requestId), options, {id: body.previewId, binding: binding(c, body.scope)});
}

export async function purgeAccount(c: LearnCtx, requestId: string, options: Options = {}) {
  return start(c, requestIdOf(requestId), options);
}

function epochOf(id: string) {
  const match = /^pg_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{22}_([1-9][0-9]{0,15})$/.exec(id);
  const epoch = Number(match?.[1]);
  if (!Number.isSafeInteger(epoch)) throw conflict();
  return epoch;
}

async function lookup(c: LearnCtx, id: string) {
  if (!id.startsWith(prefix(c))) throw missing();
  const row = await c.store.get<Job>(c.scope, 'learning_purge', id);
  if (!row || row.record.id !== id) throw missing();
  return row;
}
export async function purgeStatus(c: LearnCtx, id: string) {
  return receipt((await lookup(c, id)).record);
}

/** 在冻结事务提交后调用。擦除与复验原子提交，压缩只看已提交行，故另记断点。 */
export async function resumePurge(c: LearnCtx, id: string): Promise<PurgeReceipt> {
  try {
    const job = await transaction(c, async () => {
      const {record, rev} = await lookup(c, id);
      if (record.status === 'completed') return record;
      const settings = await readSettings(c);
      if (settings.enabled || settings.epoch !== epochOf(id)) throw conflict();
      const {targets} = await inventory(c);
      if (record.erased && !targets.length) return record;
      for (const target of targets) await c.store.delete(target.scope, target.kind, target.id);
      if ((await inventory(c)).targets.length) throw conflict();
      const erased: Job = { ...record, status: 'pending', erased: true };
      await put(c, id, erased, rev);
      return erased;
    });
    if (job.status === 'completed') return receipt(job);
    c.store.compact?.();
    return await finish(c, id, 'completed');
  } catch (error) {
    if (error instanceof LearningRefusal && error.code === 'purge_not_found') throw error;
    return finish(c, id, 'failed');
  }
}

async function finish(c: LearnCtx, id: string, status: 'completed' | 'failed') {
  return transaction(c, async () => {
    const {record, rev} = await lookup(c, id);
    if (record.status === 'completed') return receipt(record);
    const next = { ...record, status };
    await put(c, id, status === 'completed' ? receipt(next) : next, rev);
    if (status === 'completed') {
      for (const row of await jobs(c)) {
        if (row.record.status !== 'completed' && epochOf(row.id) === epochOf(id)) {
          await put(c, row.id, {...receipt(row.record), status}, row.rev);
        }
      }
    }
    return receipt(next);
  });
}

/** 仅供内部备份流程。按冻结顺序导出已确认的清除，包括中断的任务，不导出预览和压缩断点。 */
export async function listPurgeReceipts(c: LearnCtx): Promise<PurgeReceipt[]> {
  return (await jobs(c)).map(row => receipt(row.record)).sort((a,b) => epochOf(a.id) - epochOf(b.id));
}

/** 仅限恢复流程。备份之外按 scope 留存可信回执，恢复后开放业务前重放。禁止用 HTTP 请求体作为回执来源。 */
export async function replayPurgeReceipt(c: LearnCtx, saved: PurgeReceipt): Promise<PurgeReceipt> {
  const {id, counts} = saved;
  if (typeof id !== 'string' || !id.startsWith(prefix(c))) throw missing();
  const epoch = epochOf(id);
  const names = new Set<string>([...Object.values(kinds),'files','digests','notices']);
  if (!['completed','failed','pending'].includes(saved.status) || !counts ||
      Object.keys(counts).length !== names.size || Object.entries(counts).some(([k,n]) => !names.has(k) || !Number.isSafeInteger(n) || n < 0)) throw conflict();

  const job = await transaction(c, async () => {
    const current = await readSettings(c);
    const existing = await c.store.get<Job>(c.scope, 'learning_purge', id);
    if ((current.epoch ?? 0) > epoch) {
      // 重新授权后的数据不能被旧回执清除。不一致的混合备份禁止直接开放业务。
      if (existing?.record.status !== 'completed') throw conflict();
      return receipt(existing.record);
    }
    if (current.epoch === epoch) {
      if (current.enabled) throw conflict();
      // 同世代的部分恢复也要复验。若把旧内容叠加到了已有回执上，重新进入擦除流程。
      if (existing && !(await inventory(c)).targets.length) return receipt(existing.record);
    } else {
      if (await hasPendingPurge(c)) throw conflict();
      // 备份可能早于几次授权，恢复到清除时的 epoch，避免版本号再次命中旧任务。
      await freeze(c, epoch);
    }
    const pending: Job = {id, status:'pending', counts};
    await put(c, id, pending, existing?.rev ?? 0);
    return pending;
  });
  return job.status === 'completed' ? job : resumePurge(c, id);
}

// 清扫也可能在逻辑删除提交后、JSONL 压缩前中断。保留断点，下一轮即使没有过期行也会重试。
export async function sweepLearning(c: LearnCtx) {
  for (const {record} of await jobs(c)) {
    if (record.status !== 'completed' && (await resumePurge(c, record.id)).status !== 'completed') throw conflict();
  }
  const compact = await transaction(c, async () => {
    const purges = await jobs(c);
    if (purges.some(row => row.record.status !== 'completed')) return;
    const now = c.now();
    let changed = false;
    for (const {id,record} of await c.store.entries<Preview>(c.scope, 'learning_purge')) {
      if (id.startsWith('pv_') && record.expiresAt <= now) await c.store.delete(c.scope, 'learning_purge', id);
    }
    for (const {id,record} of await c.store.entries<{expiresAt: number}>(c.scope, 'learning_candidate')) {
      if (record.expiresAt <= now) {
        await c.store.delete(c.scope, 'learning_candidate', id);
        changed = true;
      }
    }
    const live = new Set<string>();
    const settings = await readSettings(c);
    // 旧版已完成的清除可能遗漏未发布提议，或仅企业库从旧备份恢复。
    // 仅修复仍处于该清除世代的个人库，普通暂停和重新授权不触发清除。
    if (!settings.enabled && purges.some(row => epochOf(row.id) === settings.epoch)) {
      const residual = await unpublished(c);
      for (const {scope,id} of residual) await c.store.delete(scope, 'learning_candidate', id);
      if (residual.length) {
        if ((await unpublished(c)).length) throw conflict();
        changed = true;
      }
    }
    for (const {id,record,rev} of await c.store.entries<ReviewJob & {expiresAt?: number}>(c.scope, 'learning_review')) {
      const active = record.status === 'queued' || record.status === 'running';
      const stale = active && (!settings.enabled || (record.settingsEpoch ?? 0) !== (settings.epoch ?? 0));
      const expiresAt = record.expiresAt ?? (record.createdAt + KEEP_MS);
      if (typeof record.reviewToken !== 'string' || !record.reviewToken.trim() || stale || expiresAt <= now) {
        await c.store.delete(c.scope, 'learning_review', id);
        changed = true;
      } else if (active) live.add(id);
      else if (record.digest || record.loadedMethods?.length) {
        if (await c.store.put(c.scope, 'learning_review', id, {...record, digest:'', loadedMethods:[]}, rev) === null) throw conflict();
        changed = true;
      }
    }
    for (const {id,record} of await pointers(c)) {
      if (!live.has(record.jobId)) {
        await c.store.delete(DIRECTORY, 'learning_queue', id);
        changed = true;
      }
    }
    if (!c.store.compact) return false;
    const pending = await c.store.get(c.scope, 'learning_purge', COMPACT);
    if (pending) return true;
    if (!changed) return false;
    if (await c.store.put(c.scope, 'learning_purge', COMPACT, {status:'pending'}, 0) === null) throw conflict();
    return true;
  });
  if (compact) {
    await transaction(c, async () => {
      if (!await c.store.get(c.scope, 'learning_purge', COMPACT)) return;
      c.store.compact?.();
      await c.store.delete(c.scope, 'learning_purge', COMPACT);
    });
  }
}
