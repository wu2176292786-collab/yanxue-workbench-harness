/**
 * 实例生命周期管理器（TASK-3.3）。
 *
 * 负责：
 *   - 按需创建：用户数据卷 + 网关虚拟密钥 + 租户 JWT + 容器；
 *   - 健康检查：secret 文件读 launch token，GET / 401 → token 交换 → 页面 200；
 *   - 复用：ready/idle 直接返回；stopped/failed 复用同一行与数据卷重启；
 *   - 闲置停机：默认 30 分钟，停止容器、保留数据卷；
 *   - 预热池：默认 2 个未绑定租户的实例，占用全局上限；
 *   - 全局上限与 FIFO 排队。
 *
 * 不负责反向代理（TASK-3.4）；但把 endpoint / pageCookie 留在内存，
 * 供 3.4 复用，绝不写库或日志。
 *
 * 预热池的真实语义（重要）：
 * Docker 容器创建后无法修改 env / 挂载卷，所以「已启动的预热容器」不能
 * 安全地改绑到另一个租户。普通用户首次使用可认领无主预热容器，
 * 固定镜像用户跳过认领，满载时只驱逐已核对归属的预热容器。
 * 详见 docs/deploy/m3-wave2-report.md。
 */

import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { createRedactingLogger } from "../../../shared/log-redact.ts";
import { PILOT_ROLES, type SpawnerConfig } from "../config.ts";
import { AppError } from "../errors.ts";
import { writeAuditBestEffort, type AuditAction } from "../audit.ts";
import { signTenantToken } from "../tenant-token.ts";
import { InstancesRepository, PILOT_PAUSED, type InstanceRow } from "./repository.ts";
import {
  canTransition,
  type InstanceStatus,
} from "./status.ts";
import {
  LAUNCH_TOKEN_PATH,
  type ContainerEndpoint,
  type ContainerInfo,
  type ContainerRuntime,
} from "./runtime.ts";
import {
  httpGet,
  checkLiveness,
  checkReadyPage,
  establishApiSession,
  establishPageSession,
  waitForReady,
} from "./health.ts";
import { keyPlaintextHash, type IssuedVirtualKey, type VirtualKeyIssuer } from "./key-issuer.ts";

export interface InstanceUser {
  userId: string;
  tenantId: string;
}

export interface InstanceView {
  id: string;
  status: InstanceStatus;
  host: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  ready: boolean;
}

export interface EnsureOutcome {
  instance: InstanceView;
  /** 本次是否新建了容器（复用为 false）。 */
  created: boolean;
  queuedMs: number;
}

export interface ManagerStats {
  maxInstances: number;
  prewarmSize: number;
  live: number;
  ready: number;
  prewarmed: number;
  queueDepth: number;
  reserved: number;
}

export type RuntimeSessionView = Readonly<RuntimeSession>;

interface RuntimeSession {
  instanceId: string;
  containerId: string;
  endpoint: ContainerEndpoint;
  /** 普通 Host（不含端口），用于 YX_INSTANCE_HOST / 数据库。 */
  publicHost: string;
  /**
   * 转发与 Cookie 交换使用的公开 authority（可能含端口）。
   * 必须与浏览器 Host、①`--trusted-host` 及 Cookie 名派生用的 authority 一致。
   */
  publicAuthority: string;
  launchToken: string;
  pageCookie: string;
}

interface Waiter {
  resolve: (slot: Slot) => void;
  reject: (error: unknown) => void;
  timer: NodeJS.Timeout;
  settled: boolean;
}

interface Slot {
  release(): void;
}

export interface InstanceManagerDeps {
  config: SpawnerConfig;
  pool: Pool;
  runtime: ContainerRuntime;
  keys: VirtualKeyIssuer;
  repo?: InstancesRepository;
  logger?: (line: string) => void;
  /** 仅控制闲置回收，续期不依赖是否启用回收。 */
  autoReaper?: boolean;
}

class Mutex {
  private chain: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.chain.then(fn, fn);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export function generateInstanceId(): string {
  return `inst_${randomBytes(8).toString("hex")}`;
}

export function generateHost(prefix: "i" | "p", domain: string): string {
  return `${prefix}-${randomBytes(5).toString("hex")}.${domain}`;
}

export function tenantVolumeName(tenantId: string): string {
  return `yx-tenant-${tenantId}-data`;
}

export function prewarmVolumeName(instanceId: string): string {
  return `yx-prewarm-${instanceId}-data`;
}

export function containerName(instanceId: string): string {
  return `yx-inst-${instanceId}`;
}

const DSH_RUN_ENV = {
  DSH_HOME: "/data/dsh-home",
  HOME: "/data/home",
  TMPDIR: "/tmp",
  NODE_ENV: "production",
  TZ: "Asia/Shanghai",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
};

/** 虚拟密钥的签发主体：实例作用域（不是用户作用域）。密钥属于实例环境；
 * 预热实例在创建时就有真实密钥，原地认领时不用也无法更换容器 env 里的密钥，
 * 归属由 user_key_hashes 按密钥指纹改记到真实用户。实例重建轮换时同时吊销
 * 实例别名和 2026-12-15 之前的用户别名，防止旧钥残留有效。
 */
function keySubject(instanceId: string): string {
  return `inst-${instanceId}`;
}

// A configuration change is not a container failure or permission to stop an active session.
const pilotPaused = "容器归属或试点配置与运行实例不符，请核实后在安全窗口明确停止。";
class PilotScopeMismatch extends Error {}
class ContainerInspectionFailed extends Error {}

function bindingsDigest(bindings: string): string {
  return createHash("sha256").update(bindings).digest("hex");
}

function safeErrorText(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return raw.replace(/\s+/g, " ").slice(0, 300);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

function toView(row: InstanceRow): InstanceView {
  return {
    id: row.id,
    status: row.status,
    host: row.host,
    lastActiveAt: row.last_active_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    ready: row.status === "ready" || row.status === "idle",
  };
}

export class InstanceManager {
  private readonly config: SpawnerConfig;
  private readonly instances: SpawnerConfig["instances"];
  private readonly pool: Pool;
  private readonly runtime: ContainerRuntime;
  private readonly keys: VirtualKeyIssuer;
  private readonly repo: InstancesRepository;
  private readonly logger: (line: string) => void;
  private readonly autoReaper: boolean;

  private readonly states = new Map<string, RuntimeSession>();
  private readonly pausedPilots = new Map<string, string>();
  // 只留签发时间推算的期限，不缓存 JWT。页面重连、长连接活动均不改变续期时间。
  private readonly renewalDue = new Map<string, { containerId: string; at: number }>();
  // 续期连续失败的次数：失败按指数退避延后下一次尝试，成功清零。
  // 持续性的权限/目录错误不再每 30 秒刷一轮日志和 Docker exec。
  private readonly renewalFailures = new Map<string, number>();
  private renewalTimer: NodeJS.Timeout | null = null;
  private renewalRunning: Promise<void> | null = null;
  private readonly activeConnections = new Map<string, number>();
  private readonly lastTouched = new Map<string, number>();
  private readonly keysByUser = new Map<string, IssuedVirtualKey>();
  private readonly userLocks = new Map<string, Promise<unknown>>();
  private readonly queue: Waiter[] = [];
  private readonly slotMutex = new Mutex();
  private readonly prewarmMutex = new Mutex();

  private reserved = 0;
  private pumping = false;
  private reaper: NodeJS.Timeout | null = null;
  private started = false;
  private shuttingDown = false;

  constructor(deps: InstanceManagerDeps) {
    this.config = deps.config;
    this.instances = deps.config.instances;
    this.pool = deps.pool;
    this.runtime = deps.runtime;
    this.keys = deps.keys;
    this.repo = deps.repo ?? new InstancesRepository(deps.pool);
    this.logger = deps.logger ?? createRedactingLogger((line) => console.log(`[instances] ${line}`));
    this.autoReaper = deps.autoReaper ?? true;
  }

  // ── 生命周期 ────────────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      await this.runtime.ping?.();
    } catch (error) {
      this.logger(`Docker 运行时不可用（创建实例时会再次报错）：${safeErrorText(error)}`);
    }
    try {
      await this.reconcile();
    } catch (error) {
      this.logger(`启动对账失败：${safeErrorText(error)}`);
    }
    if (this.runtime.replaceTenantToken) {
      // 对账接管的容器没有本进程的期限记录，立即续签，包括停机期间已经过期的实例。
      // 不 await：逐实例串行的首轮续签在实例多时会拖慢服务可用时间，
      // 续期是后台职责，实例在首轮完成前仍能用卷内的现有凭据服务。
      void this.renewTenantTokens();
      if (this.shuttingDown) return;
      this.renewalTimer = setInterval(() => void this.renewTenantTokens(), 30_000);
      this.renewalTimer.unref();
    }
    void this.replenishPrewarm().catch(error => this.logger(`预热补齐失败：${safeErrorText(error)}`));
    if (this.autoReaper) {
      const interval = Math.max(1_000, Math.min(30_000, Math.floor(this.instances.idleStopMs / 2)));
      this.reaper = setInterval(() => {
        void this.sweepIdle().catch((error) => this.logger(`闲置回收失败：${safeErrorText(error)}`));
      }, interval);
      this.reaper.unref();
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.reaper) clearInterval(this.reaper);
    this.reaper = null;
    if (this.renewalTimer) clearInterval(this.renewalTimer);
    this.renewalTimer = null;
    // 不主动停止用户实例：Spawner 重启后由 start() 对账接管。
    for (const waiter of this.queue.splice(0)) {
      waiter.settled = true;
      clearTimeout(waiter.timer);
      waiter.reject(new AppError("service_unavailable", { message: "服务正在重启，请稍后再试。" }));
    }
    await this.renewalRunning;
    this.renewalDue.clear();
  }

  private scheduleRenewal(id: string, containerId: string, expires: number): void {
    const lead = Math.min(3600, Math.floor(this.instances.tenantTokenTtlSeconds / 2));
    this.renewalDue.set(id, { containerId, at: (expires - lead) * 1000 });
  }

  /** 独立于用户活动与闲置回收。重复触发复用同一轮，失败的实例下一轮再试。 */
  renewTenantTokens(nowMs = Date.now()): Promise<void> {
    if (this.shuttingDown || !this.runtime.replaceTenantToken) return Promise.resolve();
    if (!this.renewalRunning) {
      this.renewalRunning = this.renewDue(nowMs)
        .catch(() => this.logger('查询续期实例失败，将在下一轮重试'))
        .finally(() => { this.renewalRunning = null; });
    }
    return this.renewalRunning;
  }

  private async renewDue(nowMs: number): Promise<void> {
    const replace = this.runtime.replaceTenantToken?.bind(this.runtime);
    if (!replace) return;
    // 扫描上限对齐配置上限：默认 listByStatuses 的 1000 行限制在 YX_MAX_INSTANCES 放大到
    // 几千时会让按创建时间排序的尾部实例永远扫不到。上限之上再多留预热槽位的余量。
    const scanLimit = Math.max(1_000, this.instances.maxInstances + this.instances.prewarmSize + 100);
    const rows = await this.repo.listByStatuses(['ready', 'idle'], scanLimit);
    for (const row of rows) {
      const { id, user_id: userId, container_id: containerId } = row;
      if (!userId || !row.tenant_id || !containerId || this.shuttingDown) continue;
      const due = this.renewalDue.get(id);
      if (due?.containerId === containerId && nowMs < due.at) continue;
      try {
        await this.withUserLock(userId, async () => {
          if (this.shuttingDown || this.states.get(id)?.containerId !== containerId) return;
          const info = await this.runtime.inspect(containerId);
          if (info && !this.matchesRuntimeScope(row, info)) return this.pauseForInspection(row);
          // 预热实例被原地认领后容器不换：label 里 yx.prewarm=true 且没有 yx.tenant-id。
          // 实例身份由 yx.instance-id 与 renewableOwner 的数据库核对保证，label 的租户比对
          // 对预热出身的实例按「无租户 label」豁免；正常实例仍要求租户 label 完全一致。
          const prewarmOrigin = info?.labels['yx.prewarm'] === 'true' && !info?.labels['yx.tenant-id'];
          const tenantMatches = prewarmOrigin || info?.labels['yx.tenant-id'] === row.tenant_id;
          if (!info?.running || info.id !== containerId || info.labels['yx.spawner.managed'] !== 'true' ||
              info.labels['yx.instance-id'] !== id || !tenantMatches) throw new Error('instance identity mismatch');
          if (info.labels['yx.tenant-token-file'] !== '1') {
            // 旧插件在启动时缓存环境变量，只能通过正常的停启流程升级。
            this.logger(`实例 ${id} 尚未支持文件续期，需滚动到新镜像`);
            this.renewalDue.set(id, { containerId, at: Infinity });
            return;
          }
          const tenantId = await this.repo.renewableOwner(id, userId, containerId);
          if (!tenantId || tenantId !== row.tenant_id || this.shuttingDown) return;
          const config = this.projectConfig(row);
          const { token, claims } = signTenantToken({
            tenantId, instanceId: id, config, nowSeconds: Math.floor(nowMs / 1000),
          });
          await replace(containerId, token, config.pilot ? "pilot" : undefined);
          this.scheduleRenewal(id, containerId, claims.exp);
          this.renewalFailures.delete(id);
        });
      } catch {
        // 运行时的异常有可能包含 stdin 或进程输出，不能记录其正文。
        // 连续失败按实例指数退避（1、2、4……最多 32 轮 ≈ 16 分钟一轮），成功即清零；
        // 持续性的权限/目录错误不再每 30 秒刷日志和 Docker exec。
        const failures = (this.renewalFailures.get(id) ?? 0) + 1;
        this.renewalFailures.set(id, failures);
        const backoffRounds = Math.min(32, 2 ** Math.min(failures - 1, 5));
        this.renewalDue.set(id, { containerId, at: nowMs + backoffRounds * 30_000 });
        this.logger(`实例 ${id} 租户凭据续期失败，保留原文件并在下一轮重试`);
      }
    }
  }

  /** 按需创建/复用实例。同一用户的并发请求串行化。 */
  async ensureInstance(user: InstanceUser): Promise<EnsureOutcome> {
    if (this.shuttingDown) {
      throw new AppError("service_unavailable", { message: "服务正在重启，请稍后再试。" });
    }
    const startedAt = Date.now();
    return this.withUserLock(user.userId, async () => {
      if (this.instances.production && !await this.repo.activeTenantUser(user.userId, user.tenantId))
        throw new AppError("forbidden");
      let row = await this.repo.findLatestByUser(user.userId);

      if (!row) {
        // 首次使用的用户（没有任何实例行，也就没有已有数据卷）：优先原地认领
        // 预热实例，跳过完整冷启动。认领失败自动回落到常规创建。
        const adopted = await this.adoptPrewarm(user, startedAt);
        if (adopted) return adopted;
        return this.createAndBoot(user, startedAt);
      }
      if (row.user_id !== user.userId || row.tenant_id !== user.tenantId) {
        // 只可能是同一用户的旧行；防御性检查，不泄露其他租户信息。
        throw new AppError("forbidden");
      }

      if (this.isPilotPaused(row)) throw new AppError("service_unavailable", { message: pilotPaused });
      if (row.status === "ready" || row.status === "idle") {
        if (row.status === "idle") row = await this.transition(row, "ready");
        await this.repo.markActive(row.id);
        let session = this.states.get(row.id);
        if (!session) {
          try {
            session = await this.rehydrate(row);
          } catch (error) {
            if (error instanceof PilotScopeMismatch || error instanceof ContainerInspectionFailed) {
              throw new AppError("service_unavailable", { message: error.message });
            }
            this.logger(`实例 ${row.id} 会话重建失败，将重启容器：${safeErrorText(error)}`);
            await this.stopRow(row, "rehydrate_failed");
            row = await this.repo.findById(row.id);
            if (!row) return this.createAndBoot(user, startedAt);
          }
        }
        if (this.states.has(row.id)) {
          return { instance: toView(row), created: false, queuedMs: Date.now() - startedAt };
        }
        return this.bootOrQueue(row, user, startedAt);
      }

      if (["requested", "creating", "booting", "starting"].includes(row.status)) {
        const settled = await this.waitForRow(row.id);
        if (settled.status === "ready" || settled.status === "idle") {
          await this.repo.markActive(settled.id);
          return { instance: toView(settled), created: false, queuedMs: Date.now() - startedAt };
        }
        row = settled;
      }

      if (row.status === "stopping" || row.status === "destroying") {
        const settled = await this.waitForRow(row.id);
        if (settled.status === "destroyed") {
          return this.createAndBoot(user, startedAt);
        }
        row = settled;
      }

      if (row.status === "stopped" || row.status === "failed") {
        return this.bootOrQueue(row, user, startedAt);
      }

      if (row.status === "destroyed") {
        return this.createAndBoot(user, startedAt);
      }

      throw new AppError("service_unavailable", {
        message: `工作台当前状态（${row.status}）暂时不可用，请稍后重试。`,
      });
    });
  }

  async getInstance(userId: string): Promise<InstanceView | null> {
    const row = await this.repo.findLatestByUser(userId);
    if (!row) return null;
    return this.isPilotPaused(row) ? toView({ ...row, status: "failed" }) : toView(row);
  }

  /** 停止实例：保留数据卷与虚拟密钥，下次访问可快速重启。 */
  async stopInstance(userId: string, reason = "manual"): Promise<InstanceView | null> {
    return this.withUserLock(userId, async () => {
      const row = await this.repo.findLatestByUser(userId);
      if (!row) return null;
      if (row.status === "stopped" || row.status === "destroyed") return toView(row);
      if ((this.isPilotPaused(row) || row.status === "stopping") && reason === "proxy_recover") {
        throw new AppError("service_unavailable", { message: pilotPaused });
      }
      if (row.status === "stopping" || (row.status === "failed" && this.isPilotPaused(row))) {
        await this.removeOwnedContainer(row);
        return toView(await this.finishStop(row, reason));
      }
      if (["ready", "idle"].includes(row.status)) {
        const stopped = await this.stopRow(row, reason);
        return stopped ? toView(stopped) : null;
      }
      if (["requested", "creating", "booting", "starting"].includes(row.status)) {
        const settled = await this.waitForRow(row.id);
        if (settled.status === "stopped") return toView(settled);
        if (["ready", "idle"].includes(settled.status)) {
          const stopped = await this.stopRow(settled, reason);
          return stopped ? toView(stopped) : null;
        }
        return toView(settled);
      }
      return toView(row);
    });
  }

  /**
   * 通知隔离渲染服务吊销该实例的手册签名密钥（计划 D4）。
   * 未配置渲染服务地址/管理令牌时直接跳过（本机/离线部署）；任何失败只记日志。
   */
  private async revokeHandbookKey(row: InstanceRow): Promise<void> {
    const base = this.instances.handbookRenderBase;
    const token = this.instances.handbookAdminToken;
    if (!base || !token || !row.tenant_id) return;
    try {
      const response = await fetch(`${base}/admin/revoke`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-yx-admin": token },
        body: JSON.stringify({ tenantId: row.tenant_id, instanceId: row.id }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        this.logger(`吊销手册签名密钥失败（HTTP ${response.status}），实例 ${row.id}`);
      }
    } catch (error) {
      this.logger(`吊销手册签名密钥失败（不阻塞销毁）：${safeErrorText(error)}`);
    }
  }

  /** 销毁实例与数据卷、吊销虚拟密钥（TASK-3.6 的删除流程底座）。 */
  async destroyInstance(userId: string): Promise<boolean> {
    return this.withUserLock(userId, async () => {
      const row = await this.repo.findLatestByUser(userId);
      if (!row) return false;
      let current = row;
      if (current.status === "destroyed") return true;
      if (["ready", "idle"].includes(current.status)) {
        current = (await this.stopRow(current, "destroy")) ?? current;
      } else if (["requested", "creating", "booting", "starting"].includes(current.status)) {
        current = await this.waitForRow(current.id);
        if (["ready", "idle"].includes(current.status)) {
          current = (await this.stopRow(current, "destroy")) ?? current;
        }
      } else if (current.status === "stopping") {
        await this.removeOwnedContainer(current);
        current = await this.finishStop(current, "destroy");
      }
      if (current.status === "stopped" || current.status === "failed") {
        await this.removeOwnedContainer(current);
        current = await this.transition(current, "destroying");
        if (current.volume_name) {
          await this.runtime.removeVolume(current.volume_name).catch((error) => {
            this.logger(`删除数据卷 ${current.volume_name} 失败：${safeErrorText(error)}`);
          });
        }
        await this.keys.revoke(keySubject(current.id), current.gateway_key_id).catch((error) => {
          this.logger(`吊销虚拟密钥失败：${safeErrorText(error)}`);
        });
        // 2026-12-15 之前的密钥按用户别名签发，实例作用域吊销覆盖不到。
        await this.keys.revoke(userId, null).catch(() => undefined);
        this.states.delete(current.id);
        this.renewalDue.delete(current.id);
        this.keysByUser.delete(userId);
        const destroyed = await this.transition(current, "destroyed", { clearError: true });
        await this.audit("instance.destroyed", destroyed);
        // 手册签名密钥吊销（2026-12-18，计划 D4）：实例销毁后把 (租户,实例)
        // 从渲染服务的公钥注册表移除。失败只记日志不阻塞销毁——已入库文件
        // 的验签只发生在入库时，吊销只影响后续新渲染。
        await this.revokeHandbookKey(destroyed);
        this.pumpSlots();
        return true;
      }
      return false;
    });
  }

  /**
   * TASK-3.6：删除用户前的数据处置。销毁实例、删除全部数据卷、吊销虚拟密钥，
   * 并用运行时的真实状态复核；任何一步没完成都抛错，调用方不得继续删用户。
   */
  async deleteUserData(userId: string): Promise<{
    instanceDestroyed: boolean;
    volumeRemoved: boolean;
    keyRevoked: boolean;
    keyId: string | null;
  }> {
    const rows = await this.repo.listByUser(userId, 100);
    const keyId = rows.find((row) => row.gateway_key_id)?.gateway_key_id ?? null;
    const live = rows.find((row) => row.status !== "destroyed");
    let instanceDestroyed = false;
    if (live) {
      instanceDestroyed = await this.destroyInstance(userId);
      const stillLive = await this.repo.findLatestByUser(userId);
      if (stillLive) {
        throw new AppError("service_unavailable", {
          message: "实例还没有完全销毁，请稍后重试。",
        });
      }
    }

    // 包括历史 destroyed 行遗留的卷名；以运行时实际状态为准。
    for (const row of rows) {
      if (!row.volume_name) continue;
      if (await this.runtime.volumeExists(row.volume_name)) {
        await this.runtime.removeVolume(row.volume_name);
      }
      if (await this.runtime.volumeExists(row.volume_name)) {
        throw new AppError("service_unavailable", {
          message: "数据卷还没有删除完成，请稍后重试。",
        });
      }
    }

    try {
      // 真实实现按 alias 吊销，keyId 只用于 mock 精确定位；都为 null 时 mock 会吊销该用户全部密钥。
      await this.keys.revoke(userId, keyId);
    } catch (error) {
      this.logger(`吊销用户 ${userId} 虚拟密钥失败：${safeErrorText(error)}`);
      throw new AppError("service_unavailable", {
        message: "密钥吊销没有完成，请稍后重试。",
      });
    }

    return { instanceDestroyed, volumeRemoved: true, keyRevoked: true, keyId };
  }

  // ── 闲置回收 / 统计 ─────────────────────────────────────────────

  /**
   * 停止闲置实例，顺带收敛版本落后的在役实例；返回本次停止的数量。
   * 测试可直接注入 now。
   *
   * 收敛通道（2026-12-17）：发布时活跃连接中的实例被 refreshLiveInstances 跳过，
   * 它们的 config_revision 仍旧落后。这里趁「无活跃连接」的空档补刷——
   * level-triggered，不依赖内存标记，进程重启也不丢。闲置到期的实例优先
   * 正常回收：反正要停，下一次 ensure 重建容器自然拿到最新配置，补刷无意义。
   */
  async sweepIdle(nowMs: number = Date.now()): Promise<number> {
    // 一次 sweep 只读一次版本，逐行比较。
    const currentRevision = await this.readConfigRevision();
    const rows = await this.repo.listByStatuses(["ready", "idle"]);
    let stopped = 0;
    for (const row of rows) {
      if (!row.user_id || this.userLocks.has(row.user_id)) continue;
      if (this.activeConnectionCount(row.id) > 0) continue;
      const last = (row.last_active_at ?? row.created_at).getTime();
      const idleDue = nowMs - last >= this.instances.idleStopMs;
      // NULL 版本视为落后（本功能上线前的行）。只处理 ready——idle 行
      // 紧接着就会被回收或已经停了，下次 ensure 自然收敛。
      const stale = currentRevision !== null && row.status === "ready" &&
        (row.config_revision === null || row.config_revision < currentRevision);
      if (!idleDue && !stale) continue;
      try {
        await this.withUserLock(row.user_id, async () => {
          // 续期、手动停启与闲置停机共用同一把锁。等待期间可能重新活跃或更换容器。
          const current = await this.repo.findById(row.id);
          if (!current || current.container_id !== row.container_id || current.user_id !== row.user_id ||
              (current.status !== "ready" && current.status !== "idle") || this.activeConnectionCount(row.id) > 0) return;
          if (await this.deferAutomaticStop(current) || this.activeConnectionCount(current.id)>0) return;
          if (nowMs - (current.last_active_at ?? current.created_at).getTime() >= this.instances.idleStopMs) {
            const idle = current.status === "ready" ? await this.transition(current, "idle") : current;
            if (await this.stopRow(idle, "idle_timeout")) stopped += 1;
            return;
          }
          const stillStale = currentRevision !== null && current.status === "ready" &&
            (current.config_revision === null || current.config_revision < currentRevision);
          if (!stillStale) return;
          this.logger(`实例 ${current.id} 配置落后（r${current.config_revision ?? "∅"}→r${currentRevision}），空闲补刷`);
          await this.stopRow(current, "platform_refresh");
          await this.bootRow(current, { userId: current.user_id!, tenantId: current.tenant_id! });
        });
      } catch (error) {
        this.logger(`回收/补刷实例 ${row.id} 失败：${safeErrorText(error)}`);
      }
    }
    return stopped;
  }

  async stats(): Promise<ManagerStats> {
    const counts = await this.repo.countByStatus();
    const liveStatuses = ["requested", "creating", "booting", "ready", "idle", "starting", "failed", "destroying"];
    return {
      maxInstances: this.instances.maxInstances,
      prewarmSize: this.instances.prewarmSize,
      live: liveStatuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0),
      ready: (counts.ready ?? 0) + (counts.idle ?? 0),
      prewarmed: counts.prewarmed ?? 0,
      queueDepth: this.queue.length,
      reserved: this.reserved,
    };
  }

  /** 测试 / 运维：立即补满预热池并等待完成。 */
  async prewarmNow(): Promise<number> {
    return this.replenishPrewarm();
  }

  /** 仅供 TASK-3.4 反向代理使用：内存中的 endpoint / 页面 Cookie。 */
  getRuntimeSession(instanceId: string): Readonly<RuntimeSession> | null {
    return this.states.get(instanceId) ?? null;
  }

  /** 实例的公开 authority（可能含端口），必须与浏览器 Host 一致。 */
  publicAuthority(host: string): string {
    return this.instances.publicPort ? `${host}:${this.instances.publicPort}` : host;
  }

  /**
   * 为一条 WebSocket 连接申请独立 API Cookie；遇到 401/进程重启时重新
   * 读取 secret 文件并重换页面 Cookie，再重试一次。
   * 明文 Cookie 只返回给代理，不进入日志或数据库。
   */
  async issueApiCookie(instanceId: string): Promise<{ apiCookie: string } | null> {
    let session = this.states.get(instanceId) ?? null;
    if (!session) {
      const row = await this.repo.findById(instanceId);
      if (!row || row.status === "destroyed") return null;
      try {
        session = await this.rehydrate(row);
      } catch (error) {
        this.logger(`实例 ${instanceId} 会话不可用：${safeErrorText(error)}`);
        return null;
      }
    }
    try {
      return await establishApiSession(session.endpoint, session.publicAuthority, session.launchToken);
    } catch (error) {
      this.logger(`实例 ${instanceId} API Cookie 交换失败，重换会话后重试：${safeErrorText(error)}`);
      const refreshed = await this.refreshSession(instanceId);
      if (!refreshed) return null;
      try {
        return await establishApiSession(
          refreshed.endpoint,
          refreshed.publicAuthority,
          refreshed.launchToken,
        );
      } catch (retryError) {
        this.logger(`实例 ${instanceId} API Cookie 重试失败：${safeErrorText(retryError)}`);
        return null;
      }
    }
  }

  /** 重新读取 secret 文件并重换页面 Cookie；实例已重启时 token 会变化。 */
  async refreshSession(instanceId: string): Promise<Readonly<RuntimeSession> | null> {
    const row = await this.repo.findById(instanceId);
    if (!row || row.status === "destroyed") return null;
    try {
      return await this.rehydrate(row);
    } catch (error) {
      this.logger(`实例 ${instanceId} 刷新会话失败：${safeErrorText(error)}`);
      return null;
    }
  }

  /** 代理观察到硬失败（容器退出/重连失败）时重建实例。 */
  async recoverInstance(user: InstanceUser): Promise<EnsureOutcome> {
    await this.stopInstance(user.userId, "proxy_recover");
    return this.ensureInstance(user);
  }

  /** 运营控制台 v1：容器实时资源占用；运行时不支持或容器不在运行返回 null。 */
  async containerStats(containerId: string): Promise<{ memoryBytes: number | null; cpuPercent: number | null } | null> {
    if (!this.runtime.stats) return null;
    return this.runtime.stats(containerId).catch(() => null);
  }

  /**
   * 运营控制台 v1：销毁一个预热实例（管理员强制回收）。
   * 预热实例不属于任何租户，没有可保留的数据卷；销毁后预热池自动补齐。
   */
  async destroyPrewarmInstance(instanceId: string): Promise<boolean> {
    if (this.instances.prewarmHoldIds.includes(instanceId)) {
      throw new AppError("forbidden", { message: "该预热实例已隔离，禁止回收。" });
    }
    const disposed = await this.prewarmMutex.run(async () => {
      const row = await this.repo.findById(instanceId);
      if (!row || row.user_id !== null || row.status === "destroyed") return false;
      await this.disposePrewarmRow(instanceId);
      return true;
    });
    if (!disposed) return false;
    // 补齐预热池：否则池子被管理员抽空后要等到下一次实例认领/进程重启才回填，
    // 期间每个用户都吃完整冷启动。
    void this.replenishPrewarm().catch((error) => this.logger(`预热补齐失败：${safeErrorText(error)}`));
    return true;
  }

  /**
   * 平台配置发布后滚动重建在线实例（2026-12-04）。
   *
   * 实例配置是「启动时拉取」模型：容器 env 与入口脚本在创建时固定，所以
   * 让存量实例拿到新模型/插件只能重建容器（数据卷保留，会话不丢）。逐个
   * 用户加锁、先停后建，避免和用户自己的 ensure 抢同一个实例行。
   * 预热实例不在这里重建：它们被认领时本来就销毁重建。
   *
   * 2026-12-18 事故修正：硬停会把实例里正在运行的 Agent 轮次以
   * kind:disposed 掐死（用户在管理台连改几次模型，自己的对话被反复腰斩）。
   * 有活跃长连接的实例跳过重建、记为 deferred——密钥白名单由
   * syncKeyModels 在线同步本就不依赖重启，插件/启动配置在下次自然重启
   * （闲置回收、用户重进、后续发布）时收敛。
   */
  async refreshLiveInstances(): Promise<{ total: number; refreshed: number; failed: number; deferred: number }> {
    const rows = (await this.repo.listByStatuses(["ready", "idle"])).filter(
      (row) => row.user_id && row.tenant_id,
    );
    let refreshed = 0;
    let failed = 0;
    let deferred = 0;
    for (const row of rows) {
      const userId = row.user_id!;
      // 活跃会话中的实例不硬重启（2026-12-17 事故修复：此前发布会把正在
      // 使用的用户当场踢断——庞超 6 分钟内被连踢 3 次）。它们的
      // config_revision 仍旧落后，sweepIdle 的收敛通道会在连接排空后补刷。
      if (this.activeConnectionCount(row.id) > 0) {
        deferred += 1;
        continue;
      }
      try {
        const outcome = await this.withUserLock(userId, async (): Promise<"refreshed" | "skipped" | "deferred"> => {
          const latest = await this.repo.findLiveByUser(userId);
          if (!latest || (latest.status !== "ready" && latest.status !== "idle")) return "skipped";
          // 等锁期间用户可能重新连上——锁内复核，宁可再跳一次也不踢人。
          if (await this.deferAutomaticStop(latest) || this.activeConnectionCount(latest.id) > 0) return "deferred";
          await this.stopRow(latest, "platform_refresh");
          await this.bootRow(latest, { userId, tenantId: latest.tenant_id! });
          return "refreshed";
        });
        if (outcome === "refreshed") refreshed += 1;
        else if (outcome === "deferred") deferred += 1;
      } catch (error) {
        failed += 1;
        this.logger(`实例 ${row.id} 平台配置刷新失败：${safeErrorText(error)}`);
      }
    }
    return { total: rows.length, refreshed, failed, deferred };
  }

  /** 记录最近活跃（30 秒节流，避免每个静态资源都写库）。 */
  touch(instanceId: string): void {
    const now = Date.now();
    const last = this.lastTouched.get(instanceId) ?? 0;
    if (now - last < 30_000) return;
    this.lastTouched.set(instanceId, now);
    void this.repo.markActive(instanceId).catch(() => undefined);
  }

  /** 长连接（WS/SSE）存活期间禁止闲置回收。 */
  beginConnection(instanceId: string): void {
    this.activeConnections.set(instanceId, (this.activeConnections.get(instanceId) ?? 0) + 1);
  }

  endConnection(instanceId: string): void {
    const next = (this.activeConnections.get(instanceId) ?? 1) - 1;
    if (next <= 0) this.activeConnections.delete(instanceId);
    else this.activeConnections.set(instanceId, next);
  }

  private projectConfig(row: InstanceRow) {
    const pin = this.instances.canary;
    const selected = pin && pin.userId === row.user_id ? pin : null;
    const pilot = selected?.pilot;
    const image = selected?.imageId ?? this.instances.image;
    const profile = this.instances.production;
    // Only an explicitly approved production pin can reuse the default production catalog.
    const production = selected && profile?.canaryImageId === image
      ? { ...profile, imageId: image }
      : profile?.imageId === image ? profile : undefined;
    return { ...this.instances, image, production, pilot, ...(pilot && {
      studyApiBase: pilot.studyApiBase, tenantTokenSecret: pilot.tenantTokenSecret,
    }) };
  }

  private isPilotPaused(row: InstanceRow): boolean {
    return !!row.container_id && (row.error === PILOT_PAUSED || this.pausedPilots.get(row.id) === row.container_id);
  }

  private disconnectPausedUser?: (userId: string) => void;

  onPilotPause(disconnect: (userId: string) => void): void {
    this.disconnectPausedUser = disconnect;
  }

  private async pauseForInspection(row: InstanceRow): Promise<void> {
    if (!row.container_id) return;
    this.pausedPilots.set(row.id, row.container_id);
    this.states.delete(row.id);
    this.renewalDue.delete(row.id);
    if (row.user_id) this.disconnectPausedUser?.(row.user_id);
    await this.repo.recordPilotPause(row.id, row.container_id)
      .catch(() => this.logger(`实例 ${row.id} 暂停状态写入失败，当前进程已拒绝接入`));
  }

  private matchesOwner(row: InstanceRow, info: ContainerInfo): boolean {
    const labels = info.labels;
    // Only ordinary legacy containers can omit the owner. An adopted pool container keeps
    // its original volume and labels even when the user is subsequently pinned.
    const profile = labels["yx.study-profile"];
    const ordinary = !labels["yx.study-pilot"] && (!profile || profile === "study-lite");
    const owner = labels["yx.spawner.owner"] ?? (ordinary ? "yx-cloud" : undefined);
    if (info.id !== row.container_id || labels["yx.spawner.managed"] !== "true" ||
        owner !== this.instances.owner || labels["yx.instance-id"] !== row.id) return false;
    if (labels["yx.prewarm"] === "true") {
      const adopted = labels["yx.adopted-tenant-id"];
      return !labels["yx.tenant-id"] && row.volume_name === prewarmVolumeName(row.id) &&
        (adopted ? adopted === row.tenant_id : ordinary || profile === "study-production");
    }
    return !!row.tenant_id && labels["yx.tenant-id"] === row.tenant_id;
  }

  private matchesRuntimeScope(row: InstanceRow, info: ContainerInfo): boolean {
    const { pilot, production } = this.projectConfig(row);
    const profile = info.labels["yx.study-profile"];
    if (production) {
      return this.matchesOwner(row, info) && profile === "study-production" && info.imageId === production.imageId &&
        !info.labels["yx.study-pilot"] && !info.labels["yx.study-pilot-bindings"] &&
        info.labels["yx.tenant-token-file"] === "1" && !!row.volume_name && info.dataVolume === row.volume_name &&
        (row.volume_name === prewarmVolumeName(row.id) || (!!row.tenant_id && row.volume_name === tenantVolumeName(row.tenant_id)));
    }
    if (!pilot) return info.labels["yx.study-pilot"] !== "1" && profile !== "study-experts" && profile !== "study-production";
    return this.matchesOwner(row, info) && info.labels["yx.study-profile"] === "study-experts" &&
      info.labels["yx.study-pilot"] === "1" && info.imageId === this.instances.canary?.imageId &&
      info.labels["yx.study-pilot-bindings"] === bindingsDigest(pilot.bindings);
  }

  private async deferAutomaticStop(row: InstanceRow): Promise<boolean> {
    if (this.isPilotPaused(row)) return true;
    // Re-check rows missed during startup, including former pilots. Only recycle after a trusted handover.
    if (this.started && this.states.get(row.id)?.containerId !== row.container_id) {
      try { await this.rehydrate(row); } catch { return true; }
    }
    const { pilot, production } = this.projectConfig(row);
    if (pilot || production) {
      const info = row.container_id && await this.runtime.inspect(row.container_id).catch(() => null);
      if (!info) return true;
      if (!this.matchesRuntimeScope(row, info)) {
        await this.pauseForInspection(row);
        return true;
      }
    }
    return this.studioBusy(row);
  }

  // A browser can disconnect while an approved job still runs.
  private async studioBusy(row: InstanceRow): Promise<boolean> {
    if (!this.instances.studioBackground || !row.tenant_id) return false;
    const config = this.projectConfig(row);
    try {
      const { token } = signTenantToken({ tenantId: row.tenant_id, instanceId: row.id, config });
      const response = await fetch(new URL("/api/studio/background/pending", config.studyApiBase), {
        headers: { authorization: `Bearer ${token}`, "x-yx-actor": "agent" },
        redirect: "error", signal: AbortSignal.timeout(3000),
      });
      if (response.ok && (await response.json() as { active?: boolean }).active === false) return false;
    } catch { /* availability unknown, defer until the next sweep */ }
    return true;
  }

  activeConnectionCount(instanceId: string): number {
    return this.activeConnections.get(instanceId) ?? 0;
  }

  /**
   * 当前平台配置版本（platform_meta.config_revision）。读不到（表不在、行不在、
   * 值非法）时返回 null——语义是「版本未知」，bootRow 会照样落 null，sweep
   * 的收敛比较把 null 当落后处理，不影响正确性。
   */
  async readConfigRevision(): Promise<number | null> {
    try {
      const { rows } = await this.pool.query<{ value: string }>(
        `SELECT value FROM platform_meta WHERE key = 'config_revision'`,
      );
      const parsed = Number.parseInt(rows[0]?.value ?? "", 10);
      return Number.isFinite(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  // ── 创建与启动 ──────────────────────────────────────────────────

  /**
   * 原地认领预热实例（只适用于首次使用、没有已有数据卷的用户）。
   *
   * Docker 容器创建后 env、label、挂载都不可变，所以认领不能换容器：
   * - 密钥：预热时就是实例作用域的真实密钥，直接沿用，归属改记到真实用户；
   * - 租户凭据：实例插件按请求读取 /data/tenant/token，docker exec 原子注入即生效；
   * - 数据卷：预热卷直接成为该用户的卷（卷里没有会话数据，预热实例从未登录）；
   * - 实例环境变量里的 YX_TENANT_ID 仍是 __prewarm__，它只是日志展示用途，后端鉴权
   *   只认租户 JWT，不影响功能（契约文档已注明）。
   *
   * 竞态与失败安全：DB 原子认领（FOR UPDATE SKIP LOCKED）；认领后任何一步失败
   * 整体销毁该预热实例（凭据可能已注入，不能放回池中），调用方回落常规冷启动。
   */
  private async adoptPrewarm(user: InstanceUser, startedAt: number): Promise<EnsureOutcome | null> {
    if (this.instances.prewarmSize === 0 || this.shuttingDown) return null;
    // 金丝雀用户的固定镜像与预热实例的标准镜像不一致，跳过认领走常规创建。
    if (this.instances.canary?.userId === user.userId) return null;
    return this.prewarmMutex.run(async () => {
      const row = await this.repo.adoptPrewarmed(user.userId, user.tenantId, this.instances.prewarmHoldIds);
      if (!row || !row.container_id) return null;
      const containerId = row.container_id;
      const finish = async (): Promise<EnsureOutcome | null> => {
        try {
          const { token, claims } = signTenantToken({
            tenantId: user.tenantId, instanceId: row.id, config: this.instances,
          });
          const info = await this.ownedContainer(row);
          if (info?.labels["yx.prewarm"] !== "true" || info.labels["yx.adopted-tenant-id"] ||
              !this.matchesRuntimeScope(row, info)) throw new Error("预热容器归属不符");
          let verified: RuntimeSession | undefined;
          if (this.projectConfig(row).production) {
            if (await this.repo.renewableOwner(row.id, user.userId, containerId) !== user.tenantId)
              throw new Error("预热认领归属已失效");
            const pending = await fetch(new URL("/api/studio/background/pending", this.instances.studyApiBase), {
              headers: { authorization: `Bearer ${token}`, "x-yx-actor": "agent" },
              redirect: "error", signal: AbortSignal.timeout(3000),
            });
            if (pending.status !== 200 || typeof (await pending.json() as { active?: boolean }).active !== "boolean")
              throw new Error("预热认领前项目服务未通过鉴权检查");
            // Validate the pool container and its authenticated catalog before the first tenant credential is written.
            verified = await this.rehydrate(row, false);
          }
          if (!this.runtime.replaceTenantToken) throw new Error("运行时不支持凭据注入");
          await this.runtime.replaceTenantToken(containerId, token);
          if (verified) this.states.set(row.id, verified);
          // 用量归属：预热密钥的明文只在签发它的进程内存里。同一进程认领时
          // 按指纹登记到真实用户；明文缺失（跨重启认领）时如实跳过，归属面板
          // 会显示未映射，功能与计费通道不受影响。
          const key = this.keysByUser.get(keySubject(row.id));
          if (key) {
            await this.pool.query(
              `INSERT INTO user_key_hashes (key_hash, user_id, key_id) VALUES ($1, $2, $3)
               ON CONFLICT (key_hash) DO NOTHING`,
              [keyPlaintextHash(key.key), user.userId, key.keyId],
            ).catch((error) => {
              this.logger(`登记认领密钥指纹失败（不影响认领）：${safeErrorText(error)}`);
            });
          } else {
            this.logger(`实例 ${row.id} 的预热密钥明文不在本进程，用量归属留作未映射`);
          }
          if (!this.states.has(row.id)) await this.rehydrate(row);
          this.scheduleRenewal(row.id, containerId, claims.exp);
          await this.audit("instance.started", row, { adoptedFromPrewarm: true });
          this.logger(`实例 ${row.id} 由预热池原地认领（租户 ${user.tenantId}）`);
          return { instance: toView(row), created: true, queuedMs: Date.now() - startedAt };
        } catch (error) {
          this.logger(`预热实例 ${row.id} 认领失败，整体销毁并回落冷启动：${safeErrorText(error)}`);
          await this.disposePrewarmRow(row.id);
          return null;
        }
      };
      const outcome = await finish();
      // 池中少了一个：后台补齐，不阻塞用户。
      void this.replenishPrewarm().catch((error) => this.logger(`预热补齐失败：${safeErrorText(error)}`));
      return outcome;
    });
  }

  private async createAndBoot(user: InstanceUser, startedAt: number): Promise<EnsureOutcome> {
    const slot = await this.acquireSlot();
    let row: InstanceRow | null = null;
    try {
      row = await this.insertRequested(user);
    } catch (error) {
      slot.release();
      throw error;
    }
    try {
      const booted = await this.bootRow(row, user);
      return { instance: toView(booted), created: true, queuedMs: Date.now() - startedAt };
    } finally {
      slot.release();
    }
  }

  private async bootOrQueue(row: InstanceRow, user: InstanceUser, startedAt: number): Promise<EnsureOutcome> {
    // failed 仍计入 countHolding；复用本行时再次排队会在满载下阻塞回滚。
    const slot = row.status === "failed" ? null : await this.acquireSlot();
    try {
      const booted = await this.bootRow(row, user);
      return { instance: toView(booted), created: true, queuedMs: Date.now() - startedAt };
    } finally {
      slot?.release();
    }
  }

  private async insertRequested(user: InstanceUser): Promise<InstanceRow> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.repo.createRequested({
          id: generateInstanceId(),
          userId: user.userId,
          tenantId: user.tenantId,
          host: generateHost("i", this.instances.hostDomain),
        });
      } catch (error) {
        if (!isUniqueViolation(error) || attempt === 2) throw error;
      }
    }
    throw new AppError("internal_error", { message: "无法分配实例地址，请稍后重试。" });
  }

  private async bootRow(row: InstanceRow, user: InstanceUser): Promise<InstanceRow> {
    if (row.user_id !== user.userId || row.tenant_id !== user.tenantId) throw new AppError("forbidden");
    // 只读服务端配置和已绑定的实例行。切换配置不会触碰仍在运行的实例。
    const pin = this.instances.canary;
    const pinnedImage = pin?.userId === row.user_id ? pin.imageId : null;
    const config = this.projectConfig(row);
    const desk = pinnedImage ? this.instances.deskPilot : null;
    if (config.production && (config.pilot || desk)) throw new AppError("forbidden");
    if (desk && (desk.user !== row.user_id || desk.tenant !== row.tenant_id || desk.instance !== row.id || pin?.pilot)) {
      throw new AppError("forbidden");
    }
    let current = row;
    const volume = current.volume_name ?? tenantVolumeName(user.tenantId);
    if (volume !== tenantVolumeName(user.tenantId) && volume !== prewarmVolumeName(current.id)) {
      throw new AppError("forbidden");
    }
    try {
      if (current.status === "requested") {
        current = await this.transition(current, "creating");
      }
      if (current.status === "stopped" || current.status === "failed") {
        const info = await this.ownedContainer(current, true);
        await this.removeContainer(current, info);
        current = await this.transition(current, "starting");
      }
      if (current.status === "starting" || current.status === "creating") {
        current = await this.transition(current, "booting");
      }

      const host = current.host ?? generateHost("i", this.instances.hostDomain);
      const authority = this.publicAuthority(host);
      if (current.volume_name) {
        if (!await this.runtime.volumeExists(volume)) throw new Error("原实例数据卷不存在，停止重建");
      } else {
        await this.runtime.ensureVolume(volume);
      }
      const key = await this.getKey(user.userId, current, config.pilot ? "pilot-text" : undefined);
      const { token: tenantToken, claims } = signTenantToken({
        tenantId: user.tenantId,
        instanceId: current.id,
        config,
      });

      const container = await this.runtime.create({
        name: containerName(current.id),
        image: config.image,
        instanceId: current.id,
        tenantId: user.tenantId,
        volumeName: volume,
        publicHost: authority,
        ...(config.pilot && { labels: {
          "yx.study-pilot": "1",
          "yx.study-pilot-bindings": bindingsDigest(config.pilot.bindings),
        } }),
        env: {
          ...this.buildTenantEnv(current.id, host, user.tenantId, key.key),
          ...(desk && { YX_PLATFORM_CONFIG_TOKEN: desk.token }),
          ...(desk?.paid && { YX_DESK_WORKER_TOKEN: desk.paid.worker }),
          ...(config.production && { YX_STUDY_PRODUCTION: "1", YX_PLATFORM_CONFIG_TOKEN: config.production.catalogToken }),
          ...(config.pilot ? {
            YX_EXPERT_PILOT_TOKEN: tenantToken,
            YX_STUDY_API_BASE: config.studyApiBase,
            YX_EXPERT_PILOT_BINDINGS: config.pilot.bindings,
            YX_STUDIO_BACKGROUND: "off",
            YX_GATEWAY_VIRTUAL_KEY: "",
            DSH_IMAGE_GEN_OPENAI_COMPAT_KEY: "disabled",
            YX_IMAGE_GATEWAY_BASE_URL: "http://127.0.0.1:1",
          } : { YX_TENANT_TOKEN: tenantToken }),
        },
      });

      current = await this.repo.updateStatus(current.id, "booting", {
        container_id: container.id,
        container_ip: container.endpoint.host,
        host_port: container.endpoint.port,
        volume_name: volume,
        gateway_key_id: key.keyId,
        clearError: true,
      }) as InstanceRow;
      if (!current) throw new Error("实例行在启动过程中消失");

      if (config.pilot || config.production) {
        const info = await this.runtime.inspect(container.id).catch(() => null);
        if (!info || info.id !== container.id || !this.matchesRuntimeScope(current, info)) {
          throw new PilotScopeMismatch(pilotPaused);
        }
      }
      await this.runtime.start(container.id);
      // published 模式（本机 macOS）的随机宿主机端口只有 start 之后才分配。
      const endpoint = await this.resolveStartedEndpoint(container.id, container.endpoint);
      current = (await this.repo.updateStatus(current.id, "booting", {
        container_ip: endpoint.host,
        host_port: endpoint.port,
      })) as InstanceRow;

      const session = await waitForReady({
        runtime: this.runtime,
        containerId: container.id,
        endpoint,
        host: authority,
        timeoutMs: this.instances.startTimeoutMs,
        pollMs: this.instances.healthPollMs,
        tokenPath: LAUNCH_TOKEN_PATH,
      });

      if (config.pilot || config.production) {
        await this.checkExpertCatalog(current, session.endpoint, authority, session.pageCookie);
      }
      current = await this.repo.updateStatus(current.id, "ready", {
        container_ip: session.endpoint.host,
        host_port: session.endpoint.port,
        clearError: true,
      }) as InstanceRow;
      if (!current) throw new Error("实例行在就绪时消失");
      // 收敛式刷新（migration 015）：容器此刻拉取的是当前配置，打上版本戳；
      // 失败不阻断启动——戳缺失只意味着下一次 sweep 会补刷一次。
      await this.repo.setConfigRevision(current.id, await this.readConfigRevision()).catch(() => undefined);
      await this.repo.markActive(current.id);
      current = (await this.repo.findById(current.id)) ?? current;

      this.states.set(current.id, {
        instanceId: current.id,
        containerId: container.id,
        endpoint: session.endpoint,
        publicHost: host,
        publicAuthority: authority,
        launchToken: session.launchToken,
        pageCookie: session.pageCookie,
      });
      this.scheduleRenewal(current.id, container.id, claims.exp);
      await this.audit("instance.started", current, pinnedImage ? { pinnedImage } : {});
      this.logger(`实例 ${current.id} ready（租户 ${user.tenantId}）`);
      return current;
    } catch (error) {
      const message = error instanceof PilotScopeMismatch ? PILOT_PAUSED : safeErrorText(error);
      this.logger(`实例 ${current.id} 启动失败：${message}`);
      if (canTransition(current.status, "failed")) {
        const failed = await this.repo.updateStatus(current.id, "failed", { error: message });
        if (failed) await this.audit("instance.created", failed);
      }
      throw new AppError("service_unavailable", {
        message: error instanceof PilotScopeMismatch && current.status === "failed" ? pilotPaused : "工作台启动没有完成，请稍后重试。",
      });
    }
  }

  private buildTenantEnv(
    instanceId: string,
    host: string,
    tenantId: string,
    virtualKey: string,
  ): Record<string, string> {
    return {
      ...DSH_RUN_ENV,
      YX_INSTANCE_ID: instanceId,
      YX_INSTANCE_HOST: host,
      YX_TENANT_ID: tenantId,
      YX_GATEWAY_VIRTUAL_KEY: virtualKey,
      MINIMAX_CN_API_KEY: virtualKey,
      DSH_IMAGE_GEN_OPENAI_COMPAT_KEY: virtualKey,
      YX_GATEWAY_BASE_URL: this.instances.gatewayBaseUrl,
      YX_IMAGE_GATEWAY_BASE_URL: this.instances.imageGatewayBaseUrl,
      YX_STUDY_API_BASE: this.instances.studyApiBase,
      YX_DECK_API_BASE: this.instances.deckApiBase,
      YX_STUDY_TENANT_HEADER: this.instances.studyTenantHeader,
      // 内网 web 代理（2026-12-05）：实例的搜索/抓取只认平台统一令牌；
      // 上游密钥留在网关侧，实例 env 里永远没有 DEEPSEEK_API_KEY。
      YX_WEB_PROXY_BASE: this.instances.webProxyBaseUrl,
      ...(this.instances.webProxyToken ? { YX_WEB_PROXY_TOKEN: this.instances.webProxyToken } : {}),
      // 平台级模型/插件分发（2026-12-04）：实例启动时拉取 catalog.json，
      // 真实密钥永远不在这条通道里。未配置时留空，实例端口回落镜像内置模型。
      ...(this.instances.platformConfigUrl
        ? {
            YX_PLATFORM_CONFIG_URL: this.instances.platformConfigUrl,
            YX_PLATFORM_CONFIG_TOKEN: this.instances.platformConfigToken,
            ...(this.instances.studioBackground ? {
              YX_STUDIO_BACKGROUND: "on",
              YX_STUDIO_BACKGROUND_CONCURRENCY: String(this.instances.studioBackgroundConcurrency),
            } : {}),
          }
        : {}),
      // 手册隔离渲染签名服务（2026-12-18，计划 §5.6）：不注入时插件保持
      // 「尚未开通手册文件核验」文案，向后兼容。
      ...(this.instances.handbookRenderBase
        ? { YX_HANDBOOK_RENDER_BASE: this.instances.handbookRenderBase }
        : {}),
    };
  }

  /** start 之后重新解析访问地址；拿不到有效端口时退回 create 返回值。 */
  private async resolveStartedEndpoint(
    containerId: string,
    fallback: ContainerEndpoint,
  ): Promise<ContainerEndpoint> {
    try {
      const info = await this.runtime.inspect(containerId);
      if (info?.endpoint && info.endpoint.port > 0) return info.endpoint;
    } catch {
      // 交给 waitForReady 的轮询去发现真实问题。
    }
    return fallback;
  }

  private async getKey(userId: string, row: InstanceRow, scope?: "pilot-text"): Promise<IssuedVirtualKey> {
    // 实例作用域的签发主体：容器重建即轮换，密钥生命周期跟着实例走，
    // 这也让预热实例可以带着真实密钥被原地认领。
    const subject = keySubject(row.id);
    const cached = this.keysByUser.get(subject);
    if (cached && !scope) return cached;
    if (scope) this.keysByUser.delete(subject);
    const issued = row.gateway_key_id
      ? await this.keys.rotate(subject, row.gateway_key_id, scope)
      : await this.keys.issue(subject, scope);
    if (!scope) this.keysByUser.set(subject, issued);
    // 2026-12-15 之前的密钥按用户别名签发：轮换后吊销用户别名下的旧钥，
    // 避免同一用户存在两把同时有效的密钥。吊销是幂等的，不存在的别名按成功处理。
    await this.keys.revoke(userId, null).catch((error) => {
      this.logger(`吊销旧用户别名密钥失败（不影响启动）：${safeErrorText(error)}`);
    });
    if (row.gateway_key_id !== issued.keyId) {
      await this.repo.setGatewayKeyId(row.id, issued.keyId);
    }
    // 运营控制台 v1：记录明文指纹与用户的归属，后台按它聚合生图 Redis 计数。
    // 指纹不可逆推明文；写失败不阻塞实例启动（只影响面板生图列的归属完整性）。
    await this.pool.query(
      `INSERT INTO user_key_hashes (key_hash, user_id, key_id) VALUES ($1, $2, $3)
       ON CONFLICT (key_hash) DO NOTHING`,
      [keyPlaintextHash(issued.key), userId, issued.keyId],
    ).catch((error) => {
      this.logger(`记录密钥指纹失败（不影响启动）：${safeErrorText(error)}`);
    });
    return issued;
  }

  // ── 停止 / 销毁 ─────────────────────────────────────────────────

  // A stale reference is not authority to remove a container, even on explicit stop.
  private async ownedContainer(row: InstanceRow, automatic = false): Promise<ContainerInfo | null> {
    if (!row.container_id) return null;
    const info = await this.runtime.inspect(row.container_id);
    if (!info) return null;
    if (automatic && !this.matchesRuntimeScope(row, info)) {
      await this.pauseForInspection(row);
      throw new PilotScopeMismatch(pilotPaused);
    }
    if (!this.matchesOwner(row, info)) {
      await this.pauseForInspection(row);
      throw new AppError("service_unavailable", { message: "容器归属不符，已暂停操作。" });
    }
    return info;
  }

  private async removeOwnedContainer(row: InstanceRow): Promise<void> {
    await this.removeContainer(row, await this.ownedContainer(row));
  }

  private async removeContainer(row: InstanceRow, info: ContainerInfo | null, grace = this.instances.stopGraceSeconds): Promise<void> {
    this.states.delete(row.id);
    if (!info) return;
    if (info.running) await this.runtime.stop(info.id, grace);
    await this.runtime.remove(info.id);
  }

  private async stopRow(row: InstanceRow, reason: string): Promise<InstanceRow | null> {
    if (!canTransition(row.status, "stopping")) return null;
    const automatic = ["proxy_recover", "platform_refresh", "idle_timeout", "rehydrate_failed"].includes(reason);
    const info = await this.ownedContainer(row, automatic);
    // The user lock serializes explicit retries. A failed stop keeps the slot and pause marker.
    const current = await this.transition(row, "stopping", {
      idle_stop_at: new Date(),
      ...(this.isPilotPaused(row) && { error: PILOT_PAUSED }),
    });
    await this.removeContainer(current, info);
    return this.finishStop(current, reason);
  }

  private async finishStop(current: InstanceRow, reason: string): Promise<InstanceRow> {
    const clearError = this.isPilotPaused(current);
    this.states.delete(current.id);
    const stopped = await this.transition(current, "stopped", { clearError });
    this.pausedPilots.delete(current.id);
    this.renewalDue.delete(current.id);
    await this.audit("instance.stopped", stopped, { reason });
    this.logger(`实例 ${stopped.id} stopped（${reason}）`);
    this.pumpSlots();
    return stopped;
  }

  private async waitForRow(id: string, timeoutMs = this.instances.startTimeoutMs + 5_000): Promise<InstanceRow> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const row = await this.repo.findById(id);
      if (!row) throw new AppError("not_found");
      if (!["requested", "creating", "booting", "starting", "stopping", "destroying"].includes(row.status)) {
        return row;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new AppError("service_unavailable", {
      message: "工作台仍在准备中，请稍后重试。",
    });
  }

  private async checkExpertCatalog(row: InstanceRow, endpoint: ContainerEndpoint, host: string, cookie: string): Promise<void> {
    const info = row.container_id && await this.runtime.inspect(row.container_id);
    if (!info || info.id !== row.container_id || !info.running || !this.matchesRuntimeScope(row, info))
      throw new PilotScopeMismatch("试点实例身份或任务绑定不匹配");
    const response = await httpGet(endpoint, "/study-experts/catalog", { hostHeader: host, cookie, timeoutMs: 3000 });
    let cards: unknown;
    try { cards = JSON.parse(response.body); } catch { /* do not log unexpected response bodies */ }
    if (response.status !== 200 || !Array.isArray(cards) || cards.length !== PILOT_ROLES.length ||
        !PILOT_ROLES.every(id => cards.some(card => card?.id === id && typeof card.version === "string" && card.version))) {
      throw new Error("试点专家目录不可用");
    }
  }

  private async rehydrate(row: InstanceRow, publish = true): Promise<RuntimeSession> {
    if (row.status !== "ready" && row.status !== "idle") throw new Error("工作台未就绪");
    if (this.isPilotPaused(row)) throw new PilotScopeMismatch(pilotPaused);
    if (!row.container_id) throw new Error("实例缺少容器信息");
    const info = await this.runtime.inspect(row.container_id).catch(() => {
      this.states.delete(row.id);
      throw new ContainerInspectionFailed("暂时无法核对实例身份，请稍后重试。");
    });
    // An absent endpoint does not make it safe to remove a container from a different scope.
    if (info && !this.matchesRuntimeScope(row, info)) {
      await this.pauseForInspection(row);
      throw new PilotScopeMismatch(pilotPaused);
    }
    if (!row.host || !info?.running || !info.endpoint) throw new Error("容器不在运行");
    const token = await this.runtime.readFile(row.container_id, LAUNCH_TOKEN_PATH);
    if (!token) throw new Error("未读到 launch-token");
    const authority = this.publicAuthority(row.host);
    await checkLiveness(info.endpoint, authority);
    const { pageCookie } = await establishPageSession(info.endpoint, authority, token);
    await checkReadyPage(info.endpoint, authority, pageCookie);
    const { pilot, production } = this.projectConfig(row);
    if (pilot || production) {
      try {
        await this.checkExpertCatalog(row, info.endpoint, authority, pageCookie);
      } catch {
        await this.pauseForInspection(row);
        throw new PilotScopeMismatch(pilotPaused);
      }
    }
    const session: RuntimeSession = {
      instanceId: row.id,
      containerId: row.container_id,
      endpoint: info.endpoint,
      publicHost: row.host,
      publicAuthority: authority,
      launchToken: token,
      pageCookie,
    };
    if (this.isPilotPaused(row)) throw new PilotScopeMismatch(pilotPaused);
    if (publish) this.states.set(row.id, session);
    return session;
  }

  // ── 预热池 ──────────────────────────────────────────────────────

  private async replenishPrewarm(): Promise<number> {
    if (this.instances.prewarmSize === 0 || this.shuttingDown) return 0;
    return this.prewarmMutex.run(async () => {
      let created = 0;
      while (!this.shuttingDown) {
        const current = await this.repo.countPrewarmed(this.instances.prewarmHoldIds);
        if (current >= this.instances.prewarmSize) break;
        const load = await this.computeLoad();
        if (load >= this.instances.maxInstances) break;
        // 与真实租户共用 reserved：检查与占用在同一轮事件循环内完成。
        this.reserved += 1;
        const ok = await this.createPrewarmOnce();
        if (!ok) break;
        created += 1;
      }
      return created;
    });
  }

  private async createPrewarmOnce(): Promise<boolean> {
    const id = generateInstanceId();
    const host = generateHost("p", this.instances.hostDomain);
    const authority = this.publicAuthority(host);
    const volume = prewarmVolumeName(id);
    let row: InstanceRow;
    try {
      try {
        row = await this.repo.createRequested({ id, userId: null, tenantId: null, host });
      } catch (error) {
        this.logger(`创建预热实例行失败：${safeErrorText(error)}`);
        return false;
      }
    } finally {
      // 行一旦落库就计入 countHolding；无论成功失败都归还预留槽位。
      this.reserved = Math.max(0, this.reserved - 1);
      this.pumpSlots();
    }

    try {
      let current = await this.transition(row, "creating");
      current = await this.transition(current, "booting");
      const { production } = this.projectConfig(row);
      if (production && await this.runtime.volumeExists(volume)) throw new Error("预热数据卷已存在");
      await this.runtime.ensureVolume(volume);
      // 预热实例签发真实密钥（实例作用域）：容器 env 创建后不可变，原地认领
      // 无法更换密钥，所以预热时就要是真钥。明文留在签发主体缓存里，认领时
      // 按指纹把用量归属直接登记到真实用户。未被认领前没有用户流量，没有费用。
      // 跨 Spawner 重启认领的预热实例拿不到明文，归属会显示为未映射（不影响功能），
      // 已在此类场景的注释中如实记录。
      const key = await this.keys.issue(keySubject(current.id));
      this.keysByUser.set(keySubject(current.id), key);
      const container = await this.runtime.create({
        name: containerName(current.id),
        image: this.instances.image,
        instanceId: current.id,
        tenantId: null,
        volumeName: volume,
        publicHost: authority,
        env: {
          ...DSH_RUN_ENV,
          YX_INSTANCE_ID: current.id,
          YX_INSTANCE_HOST: host,
          YX_TENANT_ID: "__prewarm__",
          YX_GATEWAY_VIRTUAL_KEY: key.key,
          MINIMAX_CN_API_KEY: key.key,
          DSH_IMAGE_GEN_OPENAI_COMPAT_KEY: key.key,
          YX_GATEWAY_BASE_URL: this.instances.gatewayBaseUrl,
          YX_IMAGE_GATEWAY_BASE_URL: this.instances.imageGatewayBaseUrl,
          YX_STUDY_API_BASE: this.instances.studyApiBase,
          YX_DECK_API_BASE: this.instances.deckApiBase,
          YX_STUDY_TENANT_HEADER: this.instances.studyTenantHeader,
          YX_WEB_PROXY_BASE: this.instances.webProxyBaseUrl,
          ...(this.instances.webProxyToken ? { YX_WEB_PROXY_TOKEN: this.instances.webProxyToken } : {}),
          ...(this.instances.platformConfigUrl
            ? {
                YX_PLATFORM_CONFIG_URL: this.instances.platformConfigUrl,
                YX_PLATFORM_CONFIG_TOKEN: production?.catalogToken ?? this.instances.platformConfigToken,
                ...(production && { YX_STUDY_PRODUCTION: "1" }),
                ...(this.instances.studioBackground ? {
                  YX_STUDIO_BACKGROUND: "on",
                  YX_STUDIO_BACKGROUND_CONCURRENCY: String(this.instances.studioBackgroundConcurrency),
                } : {}),
              }
            : {}),
        },
      });
      current = (await this.repo.updateStatus(current.id, "booting", {
        container_id: container.id,
        container_ip: container.endpoint.host,
        host_port: container.endpoint.port,
        volume_name: volume,
        gateway_key_id: key.keyId,
      })) as InstanceRow;
      if (production) {
        const info = await this.runtime.inspect(container.id);
        if (!info || !this.matchesRuntimeScope(current, info)) throw new PilotScopeMismatch(pilotPaused);
      }
      await this.runtime.start(container.id);
      const endpoint = await this.resolveStartedEndpoint(container.id, container.endpoint);
      const session = await waitForReady({
        runtime: this.runtime,
        containerId: container.id,
        endpoint,
        host: authority,
        timeoutMs: this.instances.startTimeoutMs,
        pollMs: this.instances.healthPollMs,
        tokenPath: LAUNCH_TOKEN_PATH,
      });
      if (production) await this.checkExpertCatalog(current, session.endpoint, authority, session.pageCookie);
      const ready = await this.repo.updateStatus(current.id, "prewarmed", { clearError: true });
      if (!ready) throw new Error("预热实例行消失");
      this.logger(`预热实例 ${ready.id} 就绪`);
      return true;
    } catch (error) {
      this.logger(`预热实例 ${id} 创建失败：${safeErrorText(error)}`);
      await this.disposePrewarmRow(id);
      return false;
    }
  }

  private async disposePrewarmRow(id: string): Promise<void> {
    const row = await this.repo.findById(id);
    if (!row) return;
    if (row.volume_name && row.volume_name !== prewarmVolumeName(row.id)) throw new Error("预热卷归属不符");
    const info = await this.ownedContainer(row);
    if (info?.labels["yx.adopted-tenant-id"]) throw new Error("禁止回收已认领实例");
    await this.removeContainer(row, info, 3);
    if (row.volume_name) {
      await this.runtime.removeVolume(row.volume_name).catch(() => undefined);
    }
    // 预热密钥是真实密钥：容器销毁后必须吊销，否则无人认领的密钥长期有效。
    await this.keys.revoke(keySubject(id), null).catch((error) => {
      this.logger(`吊销预热实例 ${id} 密钥失败：${safeErrorText(error)}`);
    });
    await this.repo.updateStatus(id, "destroyed", { clearError: true }).catch(() => undefined);
  }

  /** 上限告急时回收最旧的预热实例，为真实租户腾出槽位。 */
  private async evictOnePrewarm(): Promise<boolean> {
    return this.prewarmMutex.run(async () => {
      const row = await this.repo.oldestPrewarmed(this.instances.prewarmHoldIds);
      if (!row || row.user_id || row.tenant_id || row.volume_name !== prewarmVolumeName(row.id)) return false;
      let current = row;
      try {
        const info = await this.ownedContainer(row);
        current = await this.transition(current, "stopping");
        await this.removeContainer(current, info, 3);
        if (current.volume_name) {
          await this.runtime.removeVolume(current.volume_name).catch(() => undefined);
        }
        const stopped = canTransition(current.status, "stopped")
          ? await this.transition(current, "stopped")
          : current;
        const destroying = await this.transition(stopped, "destroying");
        await this.transition(destroying, "destroyed");
        await this.keys.revoke(keySubject(row.id), null).catch((error) => {
          this.logger(`吊销预热实例 ${row.id} 密钥失败：${safeErrorText(error)}`);
        });
        this.logger(`回收预热实例 ${row.id} 以腾出全局槽位`);
        return true;
      } catch (error) {
        this.logger(`回收预热实例 ${row.id} 失败：${safeErrorText(error)}`);
        return false;
      }
    });
  }

  // ── 槽位 / 排队 ─────────────────────────────────────────────────

  private async computeLoad(): Promise<number> {
    // reserved 覆盖「已分配槽位但数据库行还没落库」的窗口；预热创建同样走它，
    // 否则预热与真实租户并发时可能一起越过全局上限。
    return (await this.repo.countHolding()) + this.reserved;
  }

  private acquireSlot(): Promise<Slot> {
    if (this.queue.length >= this.instances.queueCapacity) {
      return Promise.reject(
        new AppError("service_unavailable", { message: "当前排队人数较多，请稍后再试。" }),
      );
    }
    return new Promise<Slot>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        settled: false,
        timer: setTimeout(() => {
          if (waiter.settled) return;
          waiter.settled = true;
          const index = this.queue.indexOf(waiter);
          if (index >= 0) this.queue.splice(index, 1);
          reject(new AppError("service_unavailable", { message: "工作台资源紧张，请稍后再试。" }));
        }, this.instances.queueWaitMs),
      };
      this.queue.push(waiter);
      void this.pumpSlots();
    });
  }

  private pumpSlots(): void {
    void this.slotMutex.run(async () => {
      if (this.pumping) return;
      this.pumping = true;
      try {
        while (this.queue.length > 0) {
          const load = await this.computeLoad();
          if (load < this.instances.maxInstances) {
            const waiter = this.queue.shift();
            if (!waiter || waiter.settled) continue;
            waiter.settled = true;
            clearTimeout(waiter.timer);
            this.reserved += 1;
            waiter.resolve(this.makeSlot());
            continue;
          }
          if (await this.evictOnePrewarm()) continue;
          break;
        }
      } finally {
        this.pumping = false;
      }
    });
  }

  private makeSlot(): Slot {
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.reserved = Math.max(0, this.reserved - 1);
        this.pumpSlots();
      },
    };
  }

  // ── 启动对账 ────────────────────────────────────────────────────

  private async reconcile(): Promise<void> {
    const rows = await this.repo.listByStatuses(["ready", "idle"]);
    for (const row of rows) {
      try {
        await this.rehydrate(row);
      } catch (error) {
        if (error instanceof PilotScopeMismatch || error instanceof ContainerInspectionFailed) {
          this.logger(`对账：实例 ${row.id} 身份未确认，保留原容器，暂停连接`);
          continue;
        }
        this.logger(`对账：实例 ${row.id} 不可用，标记 failed（${safeErrorText(error)}）`);
        if (canTransition(row.status, "failed")) {
          await this.repo.updateStatus(row.id, "failed", { error: "Spawner 重启后无法重连容器" });
        }
      }
    }

    let managed: Awaited<ReturnType<ContainerRuntime["listManaged"]>> = [];
    try {
      managed = await this.runtime.listManaged();
    } catch (error) {
      this.logger(`对账：列出受管容器失败：${safeErrorText(error)}`);
      return;
    }
    for (const container of managed) {
      const instanceId = container.labels["yx.instance-id"];
      if (!instanceId) continue;
      // 归属过滤（2026-12-21，PR #33 返修 P0）：同机多 compose 项目共用同一
      // Docker daemon 时，本 Spawner 只能清理本 owner 的容器——否则预发重启
      // 会把生产活实例当「无主容器」删掉（反向同样）。向后兼容：升级前创建
      // 的容器没有 owner 标签，视为默认/legacy owner（yx-cloud）所有——生产
      // Spawner（默认 owner）照常吃下并正常对账它们；任何非默认 owner 的
      // Spawner（预发）永远不得删除无 owner 标签的容器。
      const containerOwner = container.labels["yx.spawner.owner"] || "yx-cloud";
      if (containerOwner !== this.instances.owner) {
        this.logger(`对账：跳过归属 ${containerOwner} 的容器 ${container.id}（本 Spawner 归属 ${this.instances.owner}）`);
        continue;
      }
      if (!await this.repo.hasLiveReference(instanceId, container.id)) {
        this.logger(`对账：清理无主容器 ${container.id}`);
        await this.runtime.remove(container.id).catch(() => undefined);
      }
    }
  }

  // ── 工具 ────────────────────────────────────────────────────────

  private async transition(
    row: InstanceRow,
    next: InstanceStatus,
    patch: Parameters<InstancesRepository["updateStatus"]>[2] = {},
  ): Promise<InstanceRow> {
    if (!canTransition(row.status, next)) {
      throw new Error(`非法状态迁移：${row.status} → ${next}`);
    }
    const updated = await this.repo.updateStatus(row.id, next, patch);
    if (!updated) throw new Error(`实例 ${row.id} 不存在`);
    return updated;
  }

  private async audit(
    action: AuditAction,
    row: InstanceRow,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await writeAuditBestEffort(this.pool, {
      actorUserId: row.user_id,
      action,
      targetType: "instance",
      targetId: row.id,
      metadata: {
        status: row.status,
        tenantId: row.tenant_id,
        ...metadata,
      },
    });
  }

  private withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.userLocks.get(userId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(fn);
    let tail: Promise<unknown>;
    tail = result
      .catch(() => undefined)
      .finally(() => {
        if (this.userLocks.get(userId) === tail) this.userLocks.delete(userId);
      });
    this.userLocks.set(userId, tail);
    return result;
  }
}
