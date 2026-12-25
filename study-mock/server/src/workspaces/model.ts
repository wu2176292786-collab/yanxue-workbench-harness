/**
 * Workspace domain model — 团队协作 v1 的租户/成员基础。
 *
 * Design source: docs/reports/COLLAB-ENTERPRISE-REFS.md §5.2. The shape is deliberately
 * small: one workspace root, a membership row per user, and a phone-based
 * invite row. No code is copied from the surveyed projects (Penpot/Appwrite/
 * Immich are AGPL/MPL/BSD and were used as design references only).
 *
 * Roles are a closed four-value set for v1 (owner/admin/editor/viewer).
 * Capabilities are derived here once so routes and front-end cannot drift.
 */
import { randomUUID } from 'node:crypto';
import { HttpError } from '../errors.ts';

export type WorkspaceKind = 'personal' | 'team';
export type WorkspaceRole = 'owner' | 'admin' | 'editor' | 'viewer';
export type MemberStatus = 'invited' | 'active';

export const WORKSPACE_ROLES: readonly WorkspaceRole[] = ['owner', 'admin', 'editor', 'viewer'];
export const INVITABLE_ROLES: readonly WorkspaceRole[] = ['admin', 'editor', 'viewer'];

export interface Workspace {
  id: string;
  name: string;
  ownerUserId: string;
  kind: WorkspaceKind;
  brandColor: string | null;
  logoAssetId: string | null;
  plan: 'free';
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceMember {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  status: MemberStatus;
  invitedBy: string | null;
  joinedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceInvite {
  id: string;
  workspaceId: string;
  /** Invitee phone; login with this phone is what proves ownership. */
  phone: string;
  role: WorkspaceRole;
  /** SHA-256 of the one-time token (the token itself is never persisted). */
  tokenHash: string;
  invitedBy: string;
  expiresAt: number;
  acceptedAt: number | null;
  acceptedBy: string | null;
  createdAt: number;
}

export type WorkspaceAction =
  | 'view'
  | 'write'
  | 'unlockCourse'
  | 'manageMembers'
  | 'manageSettings'
  | 'deleteWorkspace';

const CAPABILITIES: Record<WorkspaceRole, ReadonlySet<WorkspaceAction>> = {
  owner: new Set(['unlockCourse', 'view', 'write', 'manageMembers', 'manageSettings', 'deleteWorkspace']),
  admin: new Set(['unlockCourse', 'view', 'write', 'manageMembers', 'manageSettings']),
  editor: new Set(['view', 'write']),
  viewer: new Set(['view']),
};

export function can(role: WorkspaceRole | null | undefined, action: WorkspaceAction): boolean {
  return !!role && CAPABILITIES[role].has(action);
}

export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return typeof value === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(value);
}

export function newWorkspaceId(): string {
  return `ws_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export function newInviteId(): string {
  return `wsi_${randomUUID().replace(/-/g, '').slice(0, 18)}`;
}

const NAME_MAX = 40;
const BRAND_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function validateWorkspaceName(raw: unknown): string {
  if (typeof raw !== 'string') throw new HttpError(400, 'invalid_field', '空间名称必须是字符串');
  const name = raw.trim();
  if (!name) throw new HttpError(400, 'missing_name', '空间名称必填');
  if (name.length > NAME_MAX) throw new HttpError(400, 'invalid_field', `空间名称最多 ${NAME_MAX} 个字符`);
  return name;
}

export function validateBrandColor(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !BRAND_COLOR_RE.test(raw)) {
    throw new HttpError(400, 'invalid_field', 'brandColor 必须是 #RRGGBB');
  }
  return raw;
}

/** Personal spaces are created by the server and are not shareable/renamable by invitations. */
export function personalWorkspaceName(userName: string): string {
  const base = userName.trim() || '我';
  return `${base}的个人空间`.slice(0, NAME_MAX);
}
