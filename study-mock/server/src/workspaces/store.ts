/**
 * Workspace persistence — dual driver, same split as projects/templates/assets:
 *   JsonlWorkspaceStore     — append-only data/workspaces.jsonl, dev/small deploys
 *   PostgresWorkspaceStore  — workspace / workspace_members / workspace_invites
 *                             (migration 010)
 *
 * The store stays dumb: role capabilities live in model.ts, invite policy and
 * personal-space bootstrap live in service.ts. Tests use the JSONL driver;
 * production uses Postgres when DATABASE_URL is set.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PgPool } from '../db/pool.ts';
import type {
  MemberStatus,
  Workspace,
  WorkspaceInvite,
  WorkspaceKind,
  WorkspaceMember,
  WorkspaceRole,
} from './model.ts';

export interface WorkspaceMembership {
  workspace: Workspace;
  role: WorkspaceRole;
  status: MemberStatus;
}

export interface WorkspaceStore {
  readonly driver: string;
  init?(): Promise<void>;
  close?(): Promise<void>;

  createWorkspace(workspace: Workspace): Promise<void>;
  getWorkspace(id: string): Promise<Workspace | null>;
  patchWorkspace(id: string, patch: Partial<Pick<Workspace, 'name' | 'brandColor' | 'logoAssetId'>>): Promise<void>;
  deleteWorkspace(id: string): Promise<void>;
  /** The single `kind='personal'` workspace owned by this user, if bootstrapped. */
  findPersonalWorkspace(ownerUserId: string): Promise<Workspace | null>;
  /** Workspaces where the user is an *active* member, most recent first. */
  listActiveForUser(userId: string): Promise<WorkspaceMembership[]>;

  getMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null>;
  listMembers(workspaceId: string): Promise<WorkspaceMember[]>;
  putMember(member: WorkspaceMember): Promise<void>;
  deleteMember(workspaceId: string, userId: string): Promise<void>;

  createInvite(invite: WorkspaceInvite): Promise<void>;
  getInvite(id: string): Promise<WorkspaceInvite | null>;
  findInviteByTokenHash(tokenHash: string): Promise<WorkspaceInvite | null>;
  listPendingInvitesForPhone(phone: string): Promise<WorkspaceInvite[]>;
  listPendingInvites(workspaceId: string): Promise<WorkspaceInvite[]>;
  /** Atomically mark an invite accepted; false when it was already used/expired. */
  acceptInvite(id: string, userId: string, now: number): Promise<boolean>;
  /** Number of invites this user created since `sinceMs` — rate-limit input. */
  countInvitesByInviter(inviterId: string, sinceMs: number): Promise<number>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

// ---------------------------------------------------------------- jsonl

type WorkspaceEvent =
  | { kind: 'workspace'; at: number; workspace: Workspace }
  | { kind: 'workspacePatch'; at: number; id: string; patch: Partial<Workspace> }
  | { kind: 'workspaceDelete'; at: number; id: string }
  | { kind: 'member'; at: number; member: WorkspaceMember }
  | { kind: 'memberDelete'; at: number; workspaceId: string; userId: string }
  | { kind: 'invite'; at: number; invite: WorkspaceInvite }
  | { kind: 'inviteAccept'; at: number; id: string; userId: string; acceptedAt: number };

export class JsonlWorkspaceStore implements WorkspaceStore {
  readonly driver = 'jsonl';
  readonly path: string;
  private workspaces = new Map<string, Workspace>();
  private members = new Map<string, WorkspaceMember>();
  private invites = new Map<string, WorkspaceInvite>();

  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    this.replay();
  }

  private key(workspaceId: string, userId: string): string {
    return `${workspaceId}\u0000${userId}`;
  }

  private replay(): void {
    if (!existsSync(this.path)) return;
    for (const line of readFileSync(this.path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        this.apply(JSON.parse(line) as WorkspaceEvent);
      } catch {
        /* tolerate a torn tail line */
      }
    }
  }

  private apply(event: WorkspaceEvent): void {
    if (!event || typeof event !== 'object') return;
    if (event.kind === 'workspace') {
      this.workspaces.set(event.workspace.id, clone(event.workspace));
      return;
    }
    if (event.kind === 'workspacePatch') {
      const ws = this.workspaces.get(event.id);
      if (ws) Object.assign(ws, clone(event.patch));
      return;
    }
    if (event.kind === 'workspaceDelete') {
      this.workspaces.delete(event.id);
      for (const [k, m] of this.members) if (m.workspaceId === event.id) this.members.delete(k);
      for (const [k, i] of this.invites) if (i.workspaceId === event.id) this.invites.delete(k);
      return;
    }
    if (event.kind === 'member') {
      this.members.set(this.key(event.member.workspaceId, event.member.userId), clone(event.member));
      return;
    }
    if (event.kind === 'memberDelete') {
      this.members.delete(this.key(event.workspaceId, event.userId));
      return;
    }
    if (event.kind === 'invite') {
      this.invites.set(event.invite.id, clone(event.invite));
      return;
    }
    if (event.kind === 'inviteAccept') {
      const invite = this.invites.get(event.id);
      if (invite) {
        invite.acceptedAt = event.acceptedAt;
        invite.acceptedBy = event.userId;
      }
    }
  }

  private append(event: WorkspaceEvent): void {
    appendFileSync(this.path, JSON.stringify(event) + '\n');
    this.apply(event);
  }

  async createWorkspace(workspace: Workspace): Promise<void> {
    this.append({ kind: 'workspace', at: Date.now(), workspace });
  }

  async getWorkspace(id: string): Promise<Workspace | null> {
    const ws = this.workspaces.get(id);
    return ws ? clone(ws) : null;
  }

  async patchWorkspace(
    id: string,
    patch: Partial<Pick<Workspace, 'name' | 'brandColor' | 'logoAssetId'>>,
  ): Promise<void> {
    this.append({ kind: 'workspacePatch', at: Date.now(), id, patch: { ...patch, updatedAt: Date.now() } });
  }

  async deleteWorkspace(id: string): Promise<void> {
    this.append({ kind: 'workspaceDelete', at: Date.now(), id });
  }

  async findPersonalWorkspace(ownerUserId: string): Promise<Workspace | null> {
    for (const ws of this.workspaces.values()) {
      if (ws.kind === 'personal' && ws.ownerUserId === ownerUserId) return clone(ws);
    }
    return null;
  }

  async listActiveForUser(userId: string): Promise<WorkspaceMembership[]> {
    const out: WorkspaceMembership[] = [];
    for (const member of this.members.values()) {
      if (member.userId !== userId || member.status !== 'active') continue;
      const ws = this.workspaces.get(member.workspaceId);
      if (!ws) continue;
      out.push({ workspace: clone(ws), role: member.role, status: member.status });
    }
    return out.sort((a, b) => b.workspace.updatedAt - a.workspace.updatedAt);
  }

  async getMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
    const m = this.members.get(this.key(workspaceId, userId));
    return m ? clone(m) : null;
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    return [...this.members.values()]
      .filter((m) => m.workspaceId === workspaceId)
      .map(clone)
      .sort((a, b) => a.createdAt - b.createdAt || a.userId.localeCompare(b.userId));
  }

  async putMember(member: WorkspaceMember): Promise<void> {
    this.append({ kind: 'member', at: Date.now(), member });
  }

  async deleteMember(workspaceId: string, userId: string): Promise<void> {
    this.append({ kind: 'memberDelete', at: Date.now(), workspaceId, userId });
  }

  async createInvite(invite: WorkspaceInvite): Promise<void> {
    this.append({ kind: 'invite', at: Date.now(), invite });
  }

  async getInvite(id: string): Promise<WorkspaceInvite | null> {
    const inv = this.invites.get(id);
    return inv ? clone(inv) : null;
  }

  async findInviteByTokenHash(tokenHash: string): Promise<WorkspaceInvite | null> {
    for (const inv of this.invites.values()) {
      if (inv.tokenHash === tokenHash) return clone(inv);
    }
    return null;
  }

  async listPendingInvitesForPhone(phone: string): Promise<WorkspaceInvite[]> {
    const now = Date.now();
    return [...this.invites.values()]
      .filter((i) => i.phone === phone && !i.acceptedAt && i.expiresAt > now)
      .map(clone)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async listPendingInvites(workspaceId: string): Promise<WorkspaceInvite[]> {
    const now = Date.now();
    return [...this.invites.values()]
      .filter((i) => i.workspaceId === workspaceId && !i.acceptedAt && i.expiresAt > now)
      .map(clone)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async acceptInvite(id: string, userId: string, now: number): Promise<boolean> {
    // Synchronous check+append: two in-process callers cannot both win.
    const invite = this.invites.get(id);
    if (!invite || invite.acceptedAt || invite.expiresAt <= now) return false;
    this.append({ kind: 'inviteAccept', at: now, id, userId, acceptedAt: now });
    return true;
  }

  async countInvitesByInviter(inviterId: string, sinceMs: number): Promise<number> {
    let count = 0;
    for (const inv of this.invites.values()) {
      if (inv.invitedBy === inviterId && inv.createdAt >= sinceMs) count += 1;
    }
    return count;
  }
}

// ---------------------------------------------------------------- postgres

interface WorkspaceRow {
  id: string;
  name: string;
  owner_user_id: string;
  kind: WorkspaceKind;
  brand_color: string | null;
  logo_asset_id: string | null;
  plan: 'free';
  created_at: Date;
  updated_at: Date;
}

interface MemberRow {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  status: MemberStatus;
  invited_by: string | null;
  joined_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface InviteRow {
  id: string;
  workspace_id: string;
  phone: string;
  role: WorkspaceRole;
  token_hash: string;
  invited_by: string;
  expires_at: Date;
  accepted_at: Date | null;
  accepted_by: string | null;
  created_at: Date;
}

function rowToWorkspace(r: WorkspaceRow): Workspace {
  return {
    id: r.id,
    name: r.name,
    ownerUserId: r.owner_user_id,
    kind: r.kind,
    brandColor: r.brand_color,
    logoAssetId: r.logo_asset_id,
    plan: r.plan,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

function rowToMember(r: MemberRow): WorkspaceMember {
  return {
    workspaceId: r.workspace_id,
    userId: r.user_id,
    role: r.role,
    status: r.status,
    invitedBy: r.invited_by,
    joinedAt: r.joined_at ? new Date(r.joined_at).getTime() : null,
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  };
}

function rowToInvite(r: InviteRow): WorkspaceInvite {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    phone: r.phone,
    role: r.role,
    tokenHash: r.token_hash,
    invitedBy: r.invited_by,
    expiresAt: new Date(r.expires_at).getTime(),
    acceptedAt: r.accepted_at ? new Date(r.accepted_at).getTime() : null,
    acceptedBy: r.accepted_by,
    createdAt: new Date(r.created_at).getTime(),
  };
}

export class PostgresWorkspaceStore implements WorkspaceStore {
  readonly driver = 'postgres';
  private readonly pool: PgPool;

  constructor(pool: PgPool) {
    this.pool = pool;
  }

  async createWorkspace(w: Workspace): Promise<void> {
    await this.pool.query(
      `INSERT INTO workspaces (id, name, owner_user_id, kind, brand_color, logo_asset_id, plan, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8 / 1000.0),to_timestamp($9 / 1000.0))`,
      [w.id, w.name, w.ownerUserId, w.kind, w.brandColor, w.logoAssetId, w.plan, w.createdAt, w.updatedAt],
    );
  }

  async getWorkspace(id: string): Promise<Workspace | null> {
    const { rows } = await this.pool.query<WorkspaceRow>('SELECT * FROM workspaces WHERE id = $1', [id]);
    return rows[0] ? rowToWorkspace(rows[0]) : null;
  }

  async patchWorkspace(
    id: string,
    patch: Partial<Pick<Workspace, 'name' | 'brandColor' | 'logoAssetId'>>,
  ): Promise<void> {
    const sets: string[] = [];
    const args: unknown[] = [];
    let i = 1;
    for (const [key, col] of [
      ['name', 'name'],
      ['brandColor', 'brand_color'],
      ['logoAssetId', 'logo_asset_id'],
    ] as const) {
      if (!(key in patch)) continue;
      sets.push(`${col} = $${i}`);
      args.push((patch as Record<string, unknown>)[key]);
      i += 1;
    }
    if (!sets.length) return;
    args.push(id);
    await this.pool.query(`UPDATE workspaces SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${i}`, args);
  }

  async deleteWorkspace(id: string): Promise<void> {
    await this.pool.query('DELETE FROM workspaces WHERE id = $1', [id]);
  }

  async findPersonalWorkspace(ownerUserId: string): Promise<Workspace | null> {
    const { rows } = await this.pool.query<WorkspaceRow>(
      "SELECT * FROM workspaces WHERE kind = 'personal' AND owner_user_id = $1 LIMIT 1",
      [ownerUserId],
    );
    return rows[0] ? rowToWorkspace(rows[0]) : null;
  }

  async listActiveForUser(userId: string): Promise<WorkspaceMembership[]> {
    const { rows } = await this.pool.query<WorkspaceRow & { member_role: WorkspaceRole }>(
      `SELECT w.*, m.role AS member_role
         FROM workspaces w
         JOIN workspace_members m ON m.workspace_id = w.id
        WHERE m.user_id = $1 AND m.status = 'active'
        ORDER BY w.updated_at DESC, w.id`,
      [userId],
    );
    return rows.map((r) => ({ workspace: rowToWorkspace(r), role: r.member_role, status: 'active' as const }));
  }

  async getMember(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
    const { rows } = await this.pool.query<MemberRow>(
      'SELECT * FROM workspace_members WHERE workspace_id = $1 AND user_id = $2',
      [workspaceId, userId],
    );
    return rows[0] ? rowToMember(rows[0]) : null;
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const { rows } = await this.pool.query<MemberRow>(
      'SELECT * FROM workspace_members WHERE workspace_id = $1 ORDER BY created_at ASC, user_id ASC',
      [workspaceId],
    );
    return rows.map(rowToMember);
  }

  async putMember(m: WorkspaceMember): Promise<void> {
    await this.pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, invited_by, joined_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,to_timestamp($6 / 1000.0),to_timestamp($7 / 1000.0),to_timestamp($8 / 1000.0))
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET
         role = EXCLUDED.role,
         status = EXCLUDED.status,
         invited_by = EXCLUDED.invited_by,
         joined_at = EXCLUDED.joined_at,
         updated_at = EXCLUDED.updated_at`,
      [
        m.workspaceId,
        m.userId,
        m.role,
        m.status,
        m.invitedBy,
        m.joinedAt ?? Date.now(),
        m.createdAt,
        m.updatedAt,
      ],
    );
  }

  async deleteMember(workspaceId: string, userId: string): Promise<void> {
    await this.pool.query('DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', [
      workspaceId,
      userId,
    ]);
  }

  async createInvite(invite: WorkspaceInvite): Promise<void> {
    await this.pool.query(
      `INSERT INTO workspace_invites (id, workspace_id, phone, role, token_hash, invited_by, expires_at, accepted_at, accepted_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7 / 1000.0),NULL,NULL,to_timestamp($8 / 1000.0))`,
      [
        invite.id,
        invite.workspaceId,
        invite.phone,
        invite.role,
        invite.tokenHash,
        invite.invitedBy,
        invite.expiresAt,
        invite.createdAt,
      ],
    );
  }

  async getInvite(id: string): Promise<WorkspaceInvite | null> {
    const { rows } = await this.pool.query<InviteRow>('SELECT * FROM workspace_invites WHERE id = $1', [id]);
    return rows[0] ? rowToInvite(rows[0]) : null;
  }

  async findInviteByTokenHash(tokenHash: string): Promise<WorkspaceInvite | null> {
    const { rows } = await this.pool.query<InviteRow>(
      'SELECT * FROM workspace_invites WHERE token_hash = $1 LIMIT 1',
      [tokenHash],
    );
    return rows[0] ? rowToInvite(rows[0]) : null;
  }

  async listPendingInvitesForPhone(phone: string): Promise<WorkspaceInvite[]> {
    const { rows } = await this.pool.query<InviteRow>(
      `SELECT * FROM workspace_invites
        WHERE phone = $1 AND accepted_at IS NULL AND expires_at > NOW()
        ORDER BY created_at DESC`,
      [phone],
    );
    return rows.map(rowToInvite);
  }

  async listPendingInvites(workspaceId: string): Promise<WorkspaceInvite[]> {
    const { rows } = await this.pool.query<InviteRow>(
      `SELECT * FROM workspace_invites
        WHERE workspace_id = $1 AND accepted_at IS NULL AND expires_at > NOW()
        ORDER BY created_at DESC`,
      [workspaceId],
    );
    return rows.map(rowToInvite);
  }

  async acceptInvite(id: string, userId: string, now: number): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE workspace_invites
          SET accepted_at = to_timestamp($2 / 1000.0), accepted_by = $3
        WHERE id = $1 AND accepted_at IS NULL AND expires_at > NOW()`,
      [id, now, userId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async countInvitesByInviter(inviterId: string, sinceMs: number): Promise<number> {
    const { rows } = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM workspace_invites WHERE invited_by = $1 AND created_at >= to_timestamp($2 / 1000.0)',
      [inviterId, sinceMs],
    );
    return Number(rows[0]?.count ?? 0);
  }
}
