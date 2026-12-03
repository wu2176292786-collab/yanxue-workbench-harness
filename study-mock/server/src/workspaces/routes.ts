/**
 * Workspace + membership + invitation routes (COLLAB-ENTERPRISE-REFS §5.2).
 *
 * Every route here needs a real identity: the workspace layer is what turns a
 * single-user workbench into a team one, so an anonymous caller gets 401 even
 * when the rest of the backend runs with AUTH_REQUIRED=false.
 *
 * Cross-space access never leaks existence: a non-member sees 404, not 403.
 * A member whose role is too low sees 403 with a readable reason.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthStore, AuthUser } from '../auth/store.ts';
import type { AssetStore } from '../assets/store.ts';
import type { ProjectStore } from '../projects/store.ts';
import type { TemplateStore } from '../templates/store.ts';
import { HttpError } from '../errors.ts';
import {
  can,
  isWorkspaceRole,
  newWorkspaceId,
  validateBrandColor,
  validateWorkspaceName,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceMember,
  type WorkspaceRole,
} from './model.ts';
import { acceptWorkspaceInvite, createWorkspaceInvite } from './service.ts';
import type { WorkspaceMembership, WorkspaceStore } from './store.ts';

export interface WorkspaceRouteCtx {
  workspaceStore?: WorkspaceStore;
  authStore: AuthStore;
  projectStore?: ProjectStore;
  assetStore?: AssetStore;
  templateStore?: TemplateStore;
}

interface MemberView {
  userId: string;
  name: string;
  phone: string;
  role: WorkspaceRole;
  status: 'invited' | 'active';
  joinedAt: number | null;
  isMe: boolean;
}

function maskPhone(phone: string): string {
  return phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : phone;
}

function requireStore(ctx: WorkspaceRouteCtx): WorkspaceStore {
  if (!ctx.workspaceStore) {
    throw new HttpError(503, 'workspace_store_unavailable', '工作空间存储未配置——请检查服务端存储初始化');
  }
  return ctx.workspaceStore;
}

function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, 'auth_required', '请先登录后再使用团队协作');
  return req.user;
}

export function registerWorkspaceRoutes(app: FastifyInstance, ctx: WorkspaceRouteCtx): void {
  const memberView = async (member: WorkspaceMember, viewerId: string): Promise<MemberView> => {
    const user = await ctx.authStore.findUserById(member.userId);
    return {
      userId: member.userId,
      name: user?.name || '未命名成员',
      phone: user?.phone ? maskPhone(user.phone) : '',
      role: member.role,
      status: member.status,
      joinedAt: member.joinedAt,
      isMe: member.userId === viewerId,
    };
  };

  const workspaceView = async (workspace: Workspace, membership: WorkspaceMembership) => {
    const members = await requireStore(ctx).listMembers(workspace.id);
    const pending = await requireStore(ctx).listPendingInvites(workspace.id);
    const [assetCount, projectCount, templateCount] = await Promise.all([
      ctx.assetStore ? ctx.assetStore.countWorkspace(workspace.id) : Promise.resolve(0),
      ctx.projectStore ? ctx.projectStore.countWorkspace(workspace.id) : Promise.resolve(0),
      ctx.templateStore ? ctx.templateStore.countWorkspace(workspace.id) : Promise.resolve(0),
    ]);
    return {
      id: workspace.id,
      name: workspace.name,
      kind: workspace.kind,
      brandColor: workspace.brandColor,
      logoAssetId: workspace.logoAssetId,
      plan: workspace.plan,
      role: membership.role,
      memberCount: members.filter((m) => m.status === 'active').length,
      invitedCount: pending.length,
      assetCount,
      projectCount,
      templateCount,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
      permissions: {
        canWrite: can(membership.role, 'write'),
        canManageMembers: can(membership.role, 'manageMembers'),
        canManageSettings: can(membership.role, 'manageSettings'),
        canDeleteWorkspace: can(membership.role, 'deleteWorkspace'),
      },
    };
  };

  const loadMembership = async (req: FastifyRequest, workspaceId: string) => {
    const user = requireUser(req);
    const store = requireStore(ctx);
    const workspace = await store.getWorkspace(workspaceId);
    if (!workspace) throw new HttpError(404, 'workspace_not_found', '找不到该工作空间');
    const member = await store.getMember(workspaceId, user.id);
    if (!member || member.status !== 'active') {
      // Do not reveal that the workspace exists to outsiders.
      throw new HttpError(404, 'workspace_not_found', '找不到该工作空间');
    }
    return { user, store, workspace, member };
  };

  const requireCapability = (member: WorkspaceMember, action: Parameters<typeof can>[1], message: string) => {
    if (!can(member.role, action)) throw new HttpError(403, 'role_not_permitted', message);
  };

  // ---------------------------------------------------------------- list / create

  app.get('/api/workspaces', async (req) => {
    const user = requireUser(req);
    const memberships = await requireStore(ctx).listActiveForUser(user.id);
    const workspaces = [];
    for (const membership of memberships) {
      workspaces.push(await workspaceView(membership.workspace, membership));
    }
    // Personal first, then team spaces by recency.
    workspaces.sort((a, b) => (a.kind === b.kind ? b.updatedAt - a.updatedAt : a.kind === 'personal' ? -1 : 1));
    return { workspaces };
  });

  app.post('/api/workspaces', async (req, reply) => {
    const user = requireUser(req);
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const name = validateWorkspaceName(body.name);
    const brandColor = validateBrandColor(body.brandColor);
    const store = requireStore(ctx);
    const now = Date.now();
    const workspace: Workspace = {
      id: newWorkspaceId(),
      name,
      ownerUserId: user.id,
      kind: 'team',
      brandColor,
      logoAssetId: null,
      plan: 'free',
      createdAt: now,
      updatedAt: now,
    };
    await store.createWorkspace(workspace);
    const member: WorkspaceMember = {
      workspaceId: workspace.id,
      userId: user.id,
      role: 'owner',
      status: 'active',
      invitedBy: null,
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await store.putMember(member);
    void reply.status(201);
    return {
      workspace: await workspaceView(workspace, { workspace, role: 'owner', status: 'active' }),
      member: await memberView(member, user.id),
    };
  });

  // ---------------------------------------------------------------- my invites
  // Registered before /:id so the static path always wins.

  app.get('/api/workspaces/invites', async (req) => {
    const user = requireUser(req);
    if (!user.phone) throw new HttpError(403, 'phone_required', '当前账号没有手机号，无法接收手机号邀请');
    const store = requireStore(ctx);
    const pending = await store.listPendingInvitesForPhone(user.phone);
    const invites = [];
    for (const invite of pending) {
      const workspace = await store.getWorkspace(invite.workspaceId);
      if (!workspace) continue;
      invites.push({
        id: invite.id,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        role: invite.role,
        invitedBy: invite.invitedBy,
        expiresAt: invite.expiresAt,
      });
    }
    return { invites };
  });

  app.post('/api/workspaces/invites/:token/accept', async (req) => {
    const user = requireUser(req);
    const { token } = req.params as { token: string };
    const result = await acceptWorkspaceInvite({ workspaceStore: requireStore(ctx) }, { token, user });
    const membership: WorkspaceMembership = {
      workspace: result.workspace,
      role: result.member.role,
      status: 'active',
    };
    return {
      workspace: await workspaceView(result.workspace, membership),
      member: await memberView(result.member, user.id),
      alreadyMember: result.alreadyMember,
    };
  });

  // ---------------------------------------------------------------- detail / settings

  app.get('/api/workspaces/:id', async (req) => {
    const { workspace, member } = await loadMembership(req, (req.params as { id: string }).id);
    return {
      workspace: await workspaceView(workspace, { workspace, role: member.role, status: 'active' }),
      member: await memberView(member, member.userId),
    };
  });

  app.patch('/api/workspaces/:id', async (req) => {
    const { workspace, member } = await loadMembership(req, (req.params as { id: string }).id);
    requireCapability(member, 'manageSettings', '你的角色不能修改空间设置');
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const patch: { name?: string; brandColor?: string | null } = {};
    if ('name' in body) patch.name = validateWorkspaceName(body.name);
    if ('brandColor' in body) patch.brandColor = validateBrandColor(body.brandColor);
    if (Object.keys(patch).length) {
      await requireStore(ctx).patchWorkspace(workspace.id, patch);
    }
    const fresh = await requireStore(ctx).getWorkspace(workspace.id);
    return {
      workspace: await workspaceView(fresh!, { workspace: fresh!, role: member.role, status: 'active' }),
    };
  });

  app.delete('/api/workspaces/:id', async (req) => {
    const { workspace, member } = await loadMembership(req, (req.params as { id: string }).id);
    if (workspace.kind === 'personal') {
      throw new HttpError(409, 'personal_workspace_protected', '个人空间不能删除');
    }
    requireCapability(member, 'deleteWorkspace', '只有空间所有者可以删除空间');
    await requireStore(ctx).deleteWorkspace(workspace.id);
    return { ok: true, deleted: workspace.id };
  });

  // ---------------------------------------------------------------- members

  app.get('/api/workspaces/:id/members', async (req) => {
    const { user, store, workspace } = await loadMembership(req, (req.params as { id: string }).id);
    const members = await store.listMembers(workspace.id);
    const views = [];
    for (const member of members) views.push(await memberView(member, user.id));
    const pending = await store.listPendingInvites(workspace.id);
    const invites = pending.map((invite) => ({
      id: invite.id,
      phone: invite.phone,
      role: invite.role,
      invitedBy: invite.invitedBy,
      expiresAt: invite.expiresAt,
      createdAt: invite.createdAt,
    }));
    return { members: views, invites };
  });

  app.post('/api/workspaces/:id/invites', async (req, reply) => {
    const { user, workspace, member } = await loadMembership(req, (req.params as { id: string }).id);
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    const role = body.role;
    if (!isWorkspaceRole(role)) {
      throw new HttpError(400, 'invalid_role', 'role 必须是 admin / editor / viewer');
    }
    const { invite, token } = await createWorkspaceInvite(
      { workspaceStore: requireStore(ctx) },
      { workspace, actor: member, phone, role },
    );
    void reply.status(201);
    return {
      invite: {
        id: invite.id,
        workspaceId: invite.workspaceId,
        phone: invite.phone,
        role: invite.role,
        expiresAt: invite.expiresAt,
      },
      // Shown once so the inviter can forward it; the server keeps only a hash.
      token,
      invitedBy: user.id,
    };
  });

  app.patch('/api/workspaces/:id/members/:userId', async (req) => {
    const { workspace, member: actor } = await loadMembership(req, (req.params as { id: string }).id);
    const { userId } = req.params as { id: string; userId: string };
    requireCapability(actor, 'manageMembers', '你的角色不能修改成员角色');
    const store = requireStore(ctx);
    const target = await store.getMember(workspace.id, userId);
    if (!target || target.status !== 'active') {
      throw new HttpError(404, 'member_not_found', '找不到该成员');
    }
    if (target.role === 'owner') throw new HttpError(409, 'cannot_change_owner', '不能修改空间所有者的角色');
    if (target.userId === actor.userId) throw new HttpError(409, 'cannot_change_own_role', '不能修改自己的角色');
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const role = body.role;
    if (!isWorkspaceRole(role) || role === 'owner') {
      throw new HttpError(400, 'invalid_role', 'role 必须是 admin / editor / viewer');
    }
    if (actor.role === 'admin' && (target.role === 'admin' || role === 'admin')) {
      throw new HttpError(403, 'role_not_permitted', '管理员不能管理其他管理员');
    }
    const updated: WorkspaceMember = { ...target, role, updatedAt: Date.now() };
    await store.putMember(updated);
    return { member: await memberView(updated, actor.userId) };
  });

  app.delete('/api/workspaces/:id/members/:userId', async (req) => {
    const { workspace, member: actor } = await loadMembership(req, (req.params as { id: string }).id);
    const { userId } = req.params as { id: string; userId: string };
    const store = requireStore(ctx);
    const target = await store.getMember(workspace.id, userId);
    if (!target) throw new HttpError(404, 'member_not_found', '找不到该成员');
    if (target.role === 'owner') throw new HttpError(409, 'cannot_remove_owner', '不能移除空间所有者');
    if (target.userId !== actor.userId) {
      requireCapability(actor, 'manageMembers', '你的角色不能移除成员');
      if (actor.role === 'admin' && target.role === 'admin') {
        throw new HttpError(403, 'role_not_permitted', '管理员不能移除其他管理员');
      }
    }
    await store.deleteMember(workspace.id, userId);
    return { ok: true, removed: userId };
  });
}
