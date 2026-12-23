/** 个人与组织内容仅在授权读取时合并。共享区不能存放个人来源的引用或台账快照。 */
import { proposeCandidate, type CandidateInput } from './candidates.ts';
import { type LearnCtx } from './ledger.ts';
import { memoryView, readMemory, renderMemoryBlock } from './memory.ts';
import { getMethod, listMethods, methodSummary } from './methods.ts';
import { LearningRefusal, MEMORY_TARGETS, type MethodRecord } from './model.ts';
import { fingerprint, memoryType, requestIdOf, requireType, type Access } from './policy.ts';
import { redactPii } from './threats.ts';

export const SHARED = 'shared.';
export function checkManager(a: Access) {
  if (!a.view.canManageOrg) throw new LearningRefusal('forbidden', '请由企业管理员操作。');
}
export function checkVersion(a: Access, token: unknown) {
  if (token !== a.view.reviewToken)
    throw new LearningRefusal('revision_conflict', '授权或成员身份已变化，请重新打开会话。');
}
export const canReadShared = (a: Access) =>
  a.active &&
  a.view.enrolled &&
  a.view.enabled &&
  !a.view.reasonCodes.some((code) => ['org_consent_required', 'not_started', 'expired'].includes(code));
export async function scopedMemory(c: LearnCtx, a: Access, inject = false) {
  const personal = [],
    shared = [];
  for (const t of MEMORY_TARGETS) {
    const allowed = a.view.allowedTypes.includes(memoryType(t));
    const entries = (inject || c.actor === 'agent') && !allowed ? [] : await readMemory(c, t);
    personal.push({ scope: 'personal', ...memoryView(t, entries) });
    if (canReadShared(a) && allowed) shared.push({ scope: 'shared', ...memoryView(t, await readMemory(a.shared, t)) });
  }
  const prompt = [
    ...shared.map((v) =>
      renderMemoryBlock(v.target, v.entries).replace(
        '用户偏好（这位用户对你做事方式的长期要求）',
        '企业共享偏好（个人偏好优先）',
      ),
    ),
    ...personal.map((v) =>
      renderMemoryBlock(v.target, v.entries).replace('企业备忘（这家机构的工作环境与约定）', '个人备忘（仅限本人）'),
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
  return { memory: personal, sharedMemory: shared, prompt };
}

// 兼容旧库中恰好以 shared. 开头的方法，使用可逆的 personal. 转义，避免和共享别名碰撞。
const externalName = (name: string) => (/^(?:shared|personal)\./.test(name) ? 'personal.' + name : name);
export const localName = (name: string) => (name.startsWith('personal.') ? name.slice(9) : name);
// 将人工确认绑定到完整内容，避免同名重建时 version 再次从 1 开始。
export const methodFingerprint = (m: MethodRecord) =>
  fingerprint([
    m.title,
    m.description,
    m.body,
    m.source,
    m.createdAt,
    m.version,
    m.state,
    m.pinned,
    m.locked,
    m.files.map((f) => [f.path, f.content, f.original, f.source]),
  ]);
export const summarizeMethod = (m: MethodRecord, scope: 'personal' | 'shared') => ({
  ...methodSummary(m),
  scope,
  fingerprint: methodFingerprint(m),
});
export async function scopedMethods(c: LearnCtx, a: Access, includeArchived = false, inject = false) {
  if (!a.view.allowedTypes.includes('method') && (inject || c.actor === 'agent')) return [];
  const mine = (await listMethods(c, { includeArchived })).map((m) => ({
    ...m,
    name: externalName(m.name),
    scope: 'personal' as const,
  }));
  const shared =
    canReadShared(a) && a.view.allowedTypes.includes('method')
      ? (await listMethods(a.shared)).map((m) => ({ ...m, name: SHARED + m.name, scope: 'shared' as const }))
      : [];
  return [...mine, ...shared];
}
export function readableMethod(c: LearnCtx, a: Access, name: string) {
  if (name.startsWith(SHARED)) {
    if (!canReadShared(a)) throw new LearningRefusal('method_not_found', '该共享方法目前不可用。');
    requireType(a, 'method');
    return { ctx: a.shared, name: name.slice(SHARED.length), scope: 'shared' as const };
  }
  if (c.actor === 'agent') requireType(a, 'method');
  return { ctx: c, name: localName(name), scope: 'personal' as const };
}
export async function shareSelected(c: LearnCtx, a: Access, b: Record<string, unknown>) {
  if (!a.view.canShare || b.confirm !== true) throw new LearningRefusal('forbidden', '共享必须由有权成员选中并确认。');
  checkVersion(a, b.reviewToken);
  const operationId = fingerprint([a.member.principal, requestIdOf(b.requestId)]);
  let input: CandidateInput;
  if (b.target === 'method' && typeof b.name === 'string' && !b.name.startsWith(SHARED)) {
    requireType(a, 'method');
    const m = await getMethod(c, localName(b.name));
    if (!m || m.version !== b.version || b.fingerprint !== methodFingerprint(m) || m.state === 'archived')
      throw new LearningRefusal('revision_conflict', '方法已变化，请重新确认。');
    if (m.files.length || /(?:references|templates)\//.test(m.body))
      throw new LearningRefusal('forbidden', '带有原文或引用文件的方法不能直接共享。');
    input = {
      kind: 'method',
      op: { action: 'create', name: m.name, title: m.title, description: m.description, body: m.body },
    };
  } else if ((b.target === 'user' || b.target === 'memory') && typeof b.content === 'string') {
    requireType(a, memoryType(b.target));
    if (!(await readMemory(c, b.target)).includes(b.content))
      throw new LearningRefusal('revision_conflict', '请重新选择要共享的原条目。');
    input = { kind: 'memory', target: b.target, ops: [{ action: 'add', content: b.content }] };
  } else throw new LearningRefusal('invalid_args', '请从个人库选择一项。');
  const text = JSON.stringify(input);
  if (text !== redactPii(text)) throw new LearningRefusal('forbidden', '内容包含个人信息，请先脱敏。');
  // 提议人退出、切换企业、清除个人数据或撤回授权都会改变令牌。已发布资产独立存在。
  return proposeCandidate(a.shared, input, {
    scope: 'shared',
    source: '成员主动共享',
    reviewToken: a.view.reviewToken,
    operationId,
    allowedTypes: a.view.allowedTypes,
  });
}
