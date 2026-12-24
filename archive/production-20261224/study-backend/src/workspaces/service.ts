/**
 * Workspace service — the policy-bearing layer above the store.
 *
 * Two responsibilities:
 *  1. Personal-workspace bootstrap (first login): create the user's personal
 *     space, backfill their legacy rows, and adopt anonymous rows that carry
 *     the same `anonKey` the browser sent at login (COLLAB-ENTERPRISE-REFS §6.2).
 *  2. Phone invitations: one-time token, 7-day expiry, rate limit, phone-match
 *     acceptance. No email service is introduced.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AuthUser } from '../auth/store.ts';
import { isValidPhone } from '../auth/service.ts';
import { HttpError } from '../errors.ts';
import type { AssetStore } from '../assets/store.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { TemplateStore } from '../templates/store.ts';
import {
  INVITABLE_ROLES,
  can,
  newInviteId,
  newWorkspaceId,
  personalWorkspaceName,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceMember,
  type WorkspaceRole,
} from './model.ts';
import type { WorkspaceStore } from './store.ts';

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITE_RATE_WINDOW_MS = 60 * 60 * 1000;
export const INVITE_RATE_LIMIT = 20;

export interface WorkspaceDataStores {
  workspaceStore: WorkspaceStore;
  projectStore?: ProjectStore;
  assetStore?: AssetStore;
  templateStore?: TemplateStore;
}

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface BootstrapResult {
  workspace: Workspace;
  created: boolean;
  backfilled: { projects: number; assets: number; templates: number };
  adopted: { projects: number; assets: number; templates: number };
}

/**
 * Create (once) the user's personal workspace and move their legacy rows into
 * it. Idempotent: called on every login, only rows with workspaceId=null move.
 *
 * Anonymous rows are adopted only when the login supplied the same `anonKey`
 * that created them. Without a key we never guess — another anonymous browser's
 * rows must not be swallowed by whoever logs in first.
 */
export async function ensurePersonalWorkspace(
  deps: WorkspaceDataStores,
  user: AuthUser,
  opts: { anonKey?: string | null } = {},
): Promise<BootstrapResult> {
  const store = deps.workspaceStore;
  let workspace = await store.findPersonalWorkspace(user.id);
  let created = false;
  if (!workspace) {
    const now = Date.now();
    const candidate: Workspace = {
      id: newWorkspaceId(),
      name: personalWorkspaceName(user.name),
      ownerUserId: user.id,
      kind: 'personal',
      brandColor: null,
      logoAssetId: null,
      plan: 'free',
      createdAt: now,
      updatedAt: now,
    };
    try {
      await store.createWorkspace(candidate);
      workspace = candidate;
      created = true;
    } catch (err) {
      // Postgres partial-unique race: another concurrent login won. Reuse it.
      const existing = await store.findPersonalWorkspace(user.id);
      if (!existing) throw err;
      workspace = existing;
    }
  }

  const member = await store.getMember(workspace.id, user.id);
  if (!member) {
    const now = Date.now();
    await store.putMember({
      workspaceId: workspace.id,
      userId: user.id,
      role: 'owner',
      status: 'active',
      invitedBy: null,
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  const backfilled = { projects: 0, assets: 0, templates: 0 };
  if (deps.projectStore) backfilled.projects = await deps.projectStore.assignWorkspaceForUser(user.id, workspace.id);
  if (deps.assetStore) backfilled.assets = await deps.assetStore.assignWorkspaceForUser(user.id, workspace.id);
  if (deps.templateStore) backfilled.templates = await deps.templateStore.assignWorkspaceForUser(user.id, workspace.id);

  const adopted = { projects: 0, assets: 0, templates: 0 };
  const anonKey = typeof opts.anonKey === 'string' && opts.anonKey.trim() ? opts.anonKey.trim() : null;
  if (anonKey) {
    if (deps.projectStore) adopted.projects = await deps.projectStore.adoptAnonymous(anonKey, user.id, workspace.id);
    if (deps.assetStore) adopted.assets = await deps.assetStore.adoptAnonymous(anonKey, user.id, workspace.id);
    if (deps.templateStore) adopted.templates = await deps.templateStore.adoptAnonymous(anonKey, user.id, workspace.id);
  }

  return { workspace, created, backfilled, adopted };
}

function assertInvitable(role: WorkspaceRole, actorRole: WorkspaceRole): void {
  if (!INVITABLE_ROLES.includes(role)) {
    throw new HttpError(400, 'invalid_role', '只能邀请为 admin / editor / viewer');
  }
  // Elevation to admin is owner-only; admins may invite editors/viewers.
  if (role === 'admin' && actorRole !== 'owner') {
    throw new HttpError(403, 'role_not_permitted', '只有空间所有者可以邀请管理员');
  }
}

export interface CreatedInvite {
  invite: WorkspaceInvite;
  /** One-time plaintext token — returned once, never stored, never logged. */
  token: string;
}

export async function createWorkspaceInvite(
  deps: { workspaceStore: WorkspaceStore },
  input: { workspace: Workspace; actor: WorkspaceMember; phone: string; role: WorkspaceRole },
): Promise<CreatedInvite> {
  const { workspace, actor } = input;
  if (workspace.kind !== 'team') {
    throw new HttpError(409, 'personal_workspace_not_shareable', '个人空间不能邀请成员——请先创建一个团队空间');
  }
  if (!can(actor.role, 'manageMembers')) {
    throw new HttpError(403, 'role_not_permitted', '你的角色不能邀请成员');
  }
  if (!isValidPhone(input.phone)) {
    throw new HttpError(400, 'invalid_phone', '手机号格式不正确');
  }
  assertInvitable(input.role, actor.role);

  const recent = await deps.workspaceStore.countInvitesByInviter(actor.userId, Date.now() - INVITE_RATE_WINDOW_MS);
  if (recent >= INVITE_RATE_LIMIT) {
    throw new HttpError(429, 'invite_rate_limited', '邀请过于频繁，请一小时后再试');
  }

  const pending = await deps.workspaceStore.listPendingInvites(workspace.id);
  if (pending.some((invite) => invite.phone === input.phone)) {
    throw new HttpError(409, 'invite_exists', '该手机号已有待接受的邀请');
  }

  const token = randomBytes(24).toString('hex');
  const now = Date.now();
  const invite: WorkspaceInvite = {
    id: newInviteId(),
    workspaceId: workspace.id,
    phone: input.phone,
    role: input.role,
    tokenHash: hashInviteToken(token),
    invitedBy: actor.userId,
    expiresAt: now + INVITE_TTL_MS,
    acceptedAt: null,
    acceptedBy: null,
    createdAt: now,
  };
  await deps.workspaceStore.createInvite(invite);
  return { invite, token };
}

/**
 * Accept a pending invite. The caller must be logged in with the invited phone;
 * the token is single-use and expiring. Returns the activated membership.
 */
export async function acceptWorkspaceInvite(
  deps: { workspaceStore: WorkspaceStore },
  input: { token: string; user: AuthUser },
): Promise<{ workspace: Workspace; member: WorkspaceMember; alreadyMember: boolean }> {
  if (typeof input.token !== 'string' || !input.token.trim()) {
    throw new HttpError(400, 'missing_token', '缺少邀请码');
  }
  const raw = input.token.trim();
  // Accept by one-time token (shared out-of-band) or by invite id (the pending
  // invite the invitee already sees after logging in with the invited phone).
  let invite = await deps.workspaceStore.findInviteByTokenHash(hashInviteToken(raw));
  if (!invite && raw.startsWith('wsi_')) invite = await deps.workspaceStore.getInvite(raw);
  // Single-use and expiry are checked before identity so a used token never
  // confirms which phone it belonged to.
  if (!invite || invite.acceptedAt || invite.expiresAt <= Date.now()) {
    throw new HttpError(404, 'invite_not_found', '邀请码无效或已被使用');
  }
  if (!input.user.phone || input.user.phone !== invite.phone) {
    throw new HttpError(403, 'invite_phone_mismatch', '请使用被邀请的手机号登录后再接受邀请');
  }
  const workspace = await deps.workspaceStore.getWorkspace(invite.workspaceId);
  if (!workspace) throw new HttpError(404, 'workspace_not_found', '找不到该空间');

  const existing = await deps.workspaceStore.getMember(workspace.id, input.user.id);
  if (existing?.status === 'active') {
    return { workspace, member: existing, alreadyMember: true };
  }

  const won = await deps.workspaceStore.acceptInvite(invite.id, input.user.id, Date.now());
  if (!won) {
    // Lost a race or expired between lookup and update.
    const current = await deps.workspaceStore.getMember(workspace.id, input.user.id);
    if (current?.status === 'active') return { workspace, member: current, alreadyMember: true };
    throw new HttpError(409, 'invite_expired', '邀请已过期或已被使用');
  }

  const now = Date.now();
  const member: WorkspaceMember = {
    workspaceId: workspace.id,
    userId: input.user.id,
    role: invite.role,
    status: 'active',
    invitedBy: invite.invitedBy,
    joinedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  await deps.workspaceStore.putMember(member);
  return { workspace, member, alreadyMember: false };
}
