/** JWT 的 sub 是账号唯一 tenant_id。只接受 Spawner 核实的归属，不信任请求里的企业、岗位或成员字段。 */
import type { ContextStore } from '../context/store.ts';
import { can, type WorkspaceRole } from '../workspaces/model.ts';
import { LearningRefusal } from './model.ts';

export const DIRECTORY = 'system:learning';
export interface Membership {
  principal: string;
  org: string;
  role: WorkspaceRole | 'removed';
  revision: number;
  disabled?: boolean;
  exited?: boolean;
  /** 切换企业后仍需支持删除旧的个人数据。 */
  previous?: string[];
}

export async function memberOf(store: ContextStore, principal: string): Promise<Membership> {
  const row = await store.get<Membership>(DIRECTORY, 'learning_member', principal);
  return row?.record ?? { principal, org: principal, role: 'owner', revision: 0 };
}

// 旧库就是账号本人的私有库，原地兼容保留条目 ID 和整条撤销链。加入其他企业时使用新地址。
const key = (s: string) => encodeURIComponent(s);
export const personalScope = (m: Pick<Membership, 'org' | 'principal'>) =>
  m.org === m.principal ? m.principal : 'learning:personal/' + key(m.org) + '/' + key(m.principal);
export const sharedScope = (org: string) => 'learning:shared/' + key(org);
export function canManage(m: Membership) {
  return m.role !== 'removed' && can(m.role, 'manageSettings');
}
export async function orgScopes(store: ContextStore, org: string) {
  const members = await store.list<Membership>(DIRECTORY, 'learning_member');
  const scopes = new Set([org, sharedScope(org)]);
  for (const { record: m } of members) {
    if (m.org === org && !m.exited) scopes.add(personalScope(m));
    // 只选该企业的历史地址，成员换组不会使原企业的汇总丢失，也不能带进新机构。
    const prior = personalScope({ org, principal: m.principal });
    if (m.previous?.includes(prior)) scopes.add(prior);
  }
  return [...scopes];
}

/** 先定位锁，再在锁内重读成员记录。换组发生在两次读取之间时拒绝使用旧地址。 */
export async function withMember<T>(
  store: ContextStore,
  principal: string,
  fn: (member: Membership) => Promise<T>,
  extra: string[] = [],
) {
  const prior = await memberOf(store, principal);
  return store.transaction(principal, async () => {
    const current = await memberOf(store, principal);
    if (prior.revision !== current.revision || prior.org !== current.org)
      throw new LearningRefusal('revision_conflict', '成员身份刚刚变化，请重新打开。');
    return fn(current);
  }, [prior.org, personalScope(prior), sharedScope(prior.org), ...extra]);
}
