import { LearningRefusal } from './model.ts';
import { mutate, type LearnCtx } from './ledger.ts';
import { invalidateLearning, setEnabled } from './settings.ts';
import { fingerprint, lowerMode, parseMode, parseTypes, requestIdOf, type Access, type Consent } from './policy.ts';

/** 同意书按账号与企业分别保存。提高上限不改变此前授权的用途和类型。 */
export async function authorize(c: LearnCtx, a: Access, body: Record<string, unknown>) {
  const org = body.scope === 'org';
  if (!org && body.scope !== 'personal') throw new LearningRefusal('invalid_args', '请选择个人或企业授权。');
  if (org && !a.view.canManageOrg) throw new LearningRefusal('forbidden', '只有企业管理员可以调整企业授权。');
  const target = org ? a.shared : c;
  const actor = a.member.principal;
  const id = 'consent:' + fingerprint([actor, requestIdOf(body.requestId)]);
  const signature = fingerprint([body.reviewToken, body.mode, body.allowedTypes, body.policyRevision]);
  const prior = await c.store.get<{ signature: string; version: number }>(target.scope, 'learning_receipt', id);
  if (prior) {
    if (prior.record.signature !== signature) throw new LearningRefusal('revision_conflict', '该请求编号已使用。');
    return { ok: true, version: prior.record.version };
  }
  if (body.reviewToken !== a.view.reviewToken || body.policyRevision !== a.view.policyRevision)
    throw new LearningRefusal('revision_conflict', '授权已经变化，请刷新确认。');
  const mode = parseMode(body.mode);
  const cap = org ? a.view.maxMode : lowerMode(a.view.maxMode, a.view.orgMode);
  const types = org ? a.view.platformTypes : a.view.platformTypes.filter((t) => a.view.orgTypes.includes(t));
  const allowedTypes = parseTypes(body.allowedTypes ?? types);
  if (
    mode !== 'off' &&
    (lowerMode(mode, cap) !== mode || !allowedTypes.length || allowedTypes.some((t) => !types.includes(t)))
  ) {
    throw new LearningRefusal('forbidden', '本次选择超出允许的模式或类型。');
  }
  const at = c.now();
  const { after } = await mutate<Consent>(c.store, target.scope, 'learning_consent', 'consent', (prev) => ({
    mode,
    allowedTypes,
    at,
    actor,
    membershipRevision: a.member.revision,
    policyRevision: a.view.policyRevision,
    version: (prev?.version ?? 0) + 1,
    ...(['off', 'manual'].includes(mode) ? { revokedAt: at } : {}),
  }));
  await invalidateLearning(target);
  await setEnabled(target, mode !== 'off');
  const version = after!.version;
  await c.store.put(target.scope, 'learning_receipt', id, { signature, version, actor, mode, allowedTypes, at }, 0);
  return { ok: true, version };
}
