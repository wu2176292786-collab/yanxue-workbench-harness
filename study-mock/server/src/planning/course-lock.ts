import type { FastifyRequest } from 'fastify';
import { actorOf } from '../browser-proof.ts';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import { can, type WorkspaceRole } from '../workspaces/model.ts';
import type { Actor, PlanningDoc } from './model.ts';

type Action = 'lock' | 'request' | 'reject' | 'unlock';
type Entry = { itemId: string; action: Action; actor: Actor; by: string; at: number };
export type CourseLock = {
  status: 'locked' | 'pending' | 'rejected' | 'unlocked';
  locker: string;
  history: Entry[];
};

function lockFor(doc: PlanningDoc, id: string) {
  return doc.courseLocks && Object.hasOwn(doc.courseLocks, id) ? doc.courseLocks[id] : undefined;
}

export function isCourseLocked(doc: PlanningDoc, id: string) {
  const lock = lockFor(doc, id);
  return !!lock && lock.status !== 'unlocked';
}

export function checkCourseLock(doc: PlanningDoc, id: string) {
  if (isCourseLocked(doc, id)) {
    throw new HttpError(409, 'course_locked', '整课已锁定，请先申请解锁。');
  }
}

export async function courseAccess(req: FastifyRequest, project: ProjectRecord,
  roleInWorkspace?: (req: FastifyRequest, id: string) => Promise<WorkspaceRole | null>) {
  const tenant = req.tenant?.sub;
  const user = req.user?.id;
  // 与私有草稿一致，实例请求须有工作台签名，旧版使用服务端已验证的个人会话。
  const actor: Actor = !tenant && user && req.headers['x-yx-actor'] !== 'agent' ? 'user' : actorOf(req);
  const by = tenant ? 'tenant:' + tenant : user ? 'user:' + user : null;
  // 租户凭据不提供代解授权。团队的项目归属和管理员能力只读服务端记录。
  const role = !tenant && user && project.workspaceId ? await roleInWorkspace?.(req, project.workspaceId) : null;
  const owner = !!user && !tenant && user === project.userId;
  const write = tenant ? tenant === project.tenantId : project.workspaceId ? can(role, 'write') : owner;
  const manage = owner || can(role, 'unlockCourse');
  const mayUnlock = (lock: CourseLock) => actor === 'user' && write && (by === lock.locker || manage);
  return { actor, by, write, mayUnlock };
}

type Access = Awaited<ReturnType<typeof courseAccess>>;

export function courseLockView(doc: PlanningDoc, access: Access) {
  return Object.fromEntries(doc.itinerary.filter(i => i.kind === 'course').map(({ itemId }) => {
    const lock = lockFor(doc, itemId);
    const status = lock?.status ?? 'unlocked';
    if (access.actor !== 'user' || !access.write) return [itemId, { status }];
    return [itemId, { status, canLock: !lock || status === 'unlocked',
      canUnlock: !!lock && status !== 'unlocked' && access.mayUnlock(lock), history: lock?.history ?? [] }];
  }));
}

export function changeCourseLock(current: PlanningDoc, body: Record<string, unknown>, access: Access, at: number) {
  const { itemId, action } = body;
  const { actor, by, write } = access;
  if (!write || !by || (actor !== 'user' && action !== 'request')) {
    throw new HttpError(403, 'user_only', '请由有权限的用户在工作台操作。');
  }
  if (typeof itemId !== 'string' || !current.itinerary.some(i => i.itemId === itemId && i.kind === 'course') ||
      (action !== 'lock' && action !== 'request' && action !== 'reject' && action !== 'unlock')) {
    throw new HttpError(400, 'invalid_planning', '请选择现有课程及有效的锁定操作。');
  }
  const lock = lockFor(current, itemId);
  const locked = lock && lock.status !== 'unlocked';
  if (locked && (action === 'unlock' || action === 'reject') && !access.mayUnlock(lock)) {
    throw new HttpError(403, 'unlock_forbidden', '请由锁定者、项目负责人或所属企业授权管理员处理。');
  }
  if ((action === 'lock' ? locked : !locked) || (action === 'reject' && lock?.status !== 'pending') ||
      (action === 'request' && lock?.status === 'pending')) {
    throw new HttpError(409, 'course_lock_state', '课程锁定状态已变化，请重新核对。');
  }
  const doc = structuredClone(current);
  const next: CourseLock = {
    status: ({ lock: 'locked', request: 'pending', reject: 'rejected', unlock: 'unlocked' } as const)[action],
    locker: action === 'lock' ? by : lock!.locker,
    history: [...lock?.history ?? [], { itemId, action, actor, by, at }],
  };
  doc.courseLocks = { ...doc.courseLocks, [itemId]: next };
  doc.revision++;
  doc.updatedBy = actor;
  doc.updatedAt = at;
  return { doc, skipSync: true };
}
