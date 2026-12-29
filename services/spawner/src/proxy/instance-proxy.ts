import { browserHeader, proofPath, signBrowser } from './browser-proof.ts';
import { currentStudentA5Quote, issueStudentA5BrowserProof, studentA5ProjectId, studentA5ProofHeader } from './student-a5-browser-proof.ts';
/**
 * 实例反向代理（TASK-3.4，契约 1 §10 / DECISIONS D1 方式 B）。
 *
 * 职责：
 *   1. 按公开 authority（i-<id>.<domain>）找到实例并校验「本人」；
 *   2. 浏览器只带 Spawner 自己的会话 Cookie；Harness 的页面/API Cookie 由
 *      Spawner 在服务端换取并注入，浏览器永远看不到 launch token 或实例 Cookie；
 *   3. HTTP 走 pageCookie；每条 WebSocket 升级单独 `/connect` 换一条 apiCookie；
 *      例外：审批 / 提问的回答（POST /api/$events/result）必须和下发它的那条 WebSocket
 *      用同一个凭据——Harness 只接受「收到事件的那个连接」的回答。所以这一个请求改用
 *      该实例当前存活的 WebSocket 的 apiCookie 发送（见 answerRemoteEvent）；
 *   4. 删除浏览器同名 Cookie 与上游 Set-Cookie，Host/Origin 保持公开 authority；
 *   5. 流式（SSE/分块）边收边发；WS 双向 TCP 转发，不缓冲。
 *
 * token / Cookie 只在内存中流转，日志只记实例 ID、路径与方法。
 */

import { Agent as HttpAgent, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join, normalize } from "node:path";
import type { Duplex } from "node:stream";
import type { Pool } from "pg";
import { createRedactingLogger } from "../../../shared/log-redact.ts";
import type { SpawnerConfig } from "../config.ts";
import type { AuthService } from "../auth/service.ts";
import type { SessionUser } from "../auth/sessions.ts";
import { AppError, isAppError } from "../errors.ts";
import { clearSessionCookie, parseCookies } from "../http/cookies.ts";
import { clientIp } from "../http/request.ts";
import { InstancesRepository, type InstanceRow } from "../instances/repository.ts";
import { RADAR_BRIDGE_PREFIX, serveRadarBridge } from "../radar/bridge.ts";
import type { RadarRemote } from "../radar-remote.ts";
import { PHOTO_DECK_BRIDGE_PREFIX, servePhotoDeckBridge } from "../photo-deck/bridge.ts";
import type { RadarService } from "../radar/service.ts";
import type { InstanceManager, RuntimeSessionView } from "../instances/manager.ts";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const REQUEST_SKIP = new Set([
  ...HOP_BY_HOP,
  "host",
  "cookie",
  "x-yx-learning-admin-key",
  // 代理不做压缩转发：避免上游压缩与再编码，SSE 也能保持逐块可读。
  "accept-encoding",
]);

const RESPONSE_SKIP = new Set([...HOP_BY_HOP, "set-cookie"]);

/**
 * 控制面 → 工作台的只读积分桥（设计稿「积分胶囊 / 我的积分」）。
 *
 * 浏览器在实例子域上同源请求这几个固定路径；Spawner 在**解析实例之前**
 * 直接用平台会话应答，请求不会进入容器。好处：
 *   - 实例零配置、不持有任何控制面凭据；
 *   - 用户身份只来自 Spawner 自己的 HttpOnly 会话 Cookie（Domain=平台域）；
 *   - 只开放三条只读路径，其余 /__yx/* 一律照常转发，控制面其他接口不可达。
 * 实现在 InstanceProxy 而不是实例插件里，避免给实例增加内网出口。
 */
export const CREDITS_BRIDGE_PREFIX = "/__yx/credits/";
export type CreditsBridgeRoute = "summary" | "transactions" | "pricing" | "redeem";

/** 纯函数：只认三条精确路径，方法只认 GET。 */
/**
 * 镜像解析：awesome 库每案例一张 case<id>.jpg；handraw 的清单 manifest.json
 * 由镜像同步脚本生成（caseId → 文件名），桥启动后按请求懒读，磁盘上没有就当 404。
 */
export function resolveInspirationImage(root: string, sourceId: string, caseId: string): string | null {
  if (!/^[A-Za-z0-9-]{1,40}$/.test(sourceId) || !/^[A-Za-z0-9-]{1,40}$/.test(caseId)) return null;
  const base = normalize(join(root, sourceId));
  if (!base.startsWith(normalize(root))) return null;
  if (sourceId === "awesome-gpt-image-2" && /^\d{1,5}$/.test(caseId)) {
    return join(base, `case${Number(caseId)}.jpg`);
  }
  // handraw-style 及其它源：走 manifest.json 之外的直接文件同名映射（同步脚本已拍平）
  return join(base, `${caseId}.webp`);
}

export function matchCreditsBridge(method: string, pathname: string): CreditsBridgeRoute | null {
  if (method === "POST" && pathname === `${CREDITS_BRIDGE_PREFIX}redeem`) return "redeem";
  if (method !== "GET") return null;
  if (pathname === `${CREDITS_BRIDGE_PREFIX}summary`) return "summary";
  if (pathname === `${CREDITS_BRIDGE_PREFIX}transactions`) return "transactions";
  if (pathname === `${CREDITS_BRIDGE_PREFIX}pricing`) return "pricing";
  return null;
}

/** 积分桥只需要这三个只读方法，便于测试注入替身。 */
export interface CreditsBridgeSource {
  summary(userId: string): Promise<unknown>;
  ledger(userId: string, limit?: number): Promise<unknown>;
  userPricing(): Promise<unknown>;
  redeem(user: SessionUser, code: string, ip: string): Promise<{ credits: number; summary: unknown }>;
}

export interface InstanceProxyDeps {
  config: SpawnerConfig;
  pool: Pool;
  auth: AuthService;
  manager: InstanceManager;
  repo?: InstancesRepository;
  /** 薄积分层；mock 模式可为 null，此时积分桥返回 503。 */
  credits?: CreditsBridgeSource | null;
  /** 商机雷达；未启用时为 null，桥返回 503。 */
  radar?: RadarService | null;
  radarRemote?: RadarRemote | null;
  radarUpgradeDir?: string;
  logger?: (line: string) => void;
}

// 只替换已发布的完整旧模块。摘要包含发布文件末尾的 LF，合并后的 JS 可能已去掉它。
const previousRadar = new Set([
  "2f789340338d34b68632a172e42d90ff5d9a6fd302d8201fc087fdb959d49ee3",
  "32ecfa680a52f599fe5498cc441d0e2ca29165fa93e13744c07fc753e3c53024",
  "f29968b6e1d4a21b4586f69e0db03dc802d949271e3aab1614b2a29c9ecd84da",
  "d36dadd4bb632f10fa1bd83daa356984c204a24246d9251dfb2f6d96fd9f9141",
  "0b3fff441e538e69d17c441e2dcfd2faa6bc45a986aad6237adf2a11a3f9f276",
  "7bfac1e328bf8f6f9d634eb065a14faa95b116f3f8f31b41433043ec6781cffc",
  "1848d80e17c9db5754fff90d417c317f24f391d85e7201961a40595a13191860",
]);

function readRadarUpgrade(dir: string): Buffer | null {
  try {
    const bytes = readFileSync(join(dir, "new.txt"));
    if (createHash("sha256").update(bytes).digest("hex") === "3bd163bf04bef86cc9e12f40be1a7103bd4d1e415a77997359c83360465c56a9") {
      return bytes.subarray(0, -1);
    }
  } catch {
    return null;
  }
  return null;
}

function upgradeRadarBundle(raw: Buffer, current: Buffer): Buffer | null {
  const start = raw.indexOf('window.__ModuleLoader__.load({\n\tid: "dsh-study-radar",');
  if (start < 0) return null;
  const tail = "\n\t\treturn module.exports;\n\t}\n});";
  const pos = raw.indexOf(tail, start);
  if (pos < 0) return null;
  const end = pos + tail.length;
  const digest = createHash("sha256").update(raw.subarray(start, end)).update("\n").digest("hex");
  if (!previousRadar.has(digest)) return null;
  return Buffer.concat([raw.subarray(0, start), current, raw.subarray(end)]);
}

interface ReadyInstance {
  row: InstanceRow;
  session: RuntimeSessionView;
}

function normalizeAuthority(authority: string): string {
  try {
    const url = new URL(`http://${authority}`);
    const port = url.port && url.port !== "80" && url.port !== "443" ? `:${url.port}` : "";
    return `${url.hostname.toLowerCase()}${port}`;
  } catch {
    return authority.trim().toLowerCase();
  }
}

function hostnameOf(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  try {
    return new URL(`http://${rawHost}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function statusText(status: number): string {
  if (status === 403) return "Forbidden";
  if (status === 404) return "Not Found";
  if (status === 429) return "Too Many Requests";
  if (status === 503) return "Service Unavailable";
  return "Bad Gateway";
}

function writePlain(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void {
  const payload = Buffer.from(body, "utf8");
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": String(payload.length),
    "cache-control": "no-store",
    ...extra,
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  });
  res.end(body);
}

export class InstanceProxy {
  private readonly config: SpawnerConfig;
  private readonly auth: AuthService;
  private readonly manager: InstanceManager;
  private readonly repo: InstancesRepository;
  private readonly credits: CreditsBridgeSource | null;
  private readonly radar: RadarService | null;
  private readonly radarRemote: RadarRemote | null;
  private readonly radarUpgrade: Buffer | null;
  private readonly logger: (line: string) => void;

  constructor(deps: InstanceProxyDeps) {
    this.config = deps.config;
    this.auth = deps.auth;
    this.manager = deps.manager;
    this.manager.onPilotPause?.(userId => this.disconnectUser(userId));
    this.repo = deps.repo ?? new InstancesRepository(deps.pool);
    this.credits = deps.credits ?? null;
    this.radar = deps.radar ?? null;
    this.radarRemote = deps.radarRemote ?? null;
    this.radarUpgrade = readRadarUpgrade(deps.radarUpgradeDir ?? join(import.meta.dirname, "../../radar-upgrade"));
    this.logger = deps.logger ?? createRedactingLogger((line) => console.log(`[proxy] ${line}`));
  }

  /** 是否是实例子域名（Spawner 自身域名不进入代理）。 */
  matchesHost(rawHost: string | undefined): boolean {
    const hostname = hostnameOf(rawHost);
    if (!hostname) return false;
    return hostname.endsWith(`.${this.config.instances.hostDomain}`);
  }

  /** 每个实例当前存活的 WebSocket 所用的 apiCookie（只在内存里，连接断开即移除）。 */
  private readonly liveApiCookies = new Map<string, Set<string>>();
  private readonly userConnections = new Map<string, Set<Duplex | ServerResponse>>();

  /** 即便实例停机失败，也不能让旧 WebSocket 或事件流继续接收数据。 */
  disconnectUser(userId: string): void {
    const connections = this.userConnections.get(userId);
    this.userConnections.delete(userId);
    for (const connection of connections ?? []) connection.destroy();
    for (const [host, cached] of this.instanceRowCache) {
      if (cached.row.user_id === userId) this.instanceRowCache.delete(host);
    }
  }

  private track(userId: string, connection: Duplex | ServerResponse): void {
    if (connection.destroyed) return;
    const connections = this.userConnections.get(userId) ?? new Set<Duplex | ServerResponse>();
    this.userConnections.set(userId, connections);
    connections.add(connection);
    connection.once("close", () => {
      connections.delete(connection);
      if (!connections.size && this.userConnections.get(userId) === connections) this.userConnections.delete(userId);
    });
  }

  /** 兑换码防爆破滑窗限流（每用户/每 IP 每 10 分钟最多 10 次尝试）。 */
  private readonly redeemAttempts = new Map<string, number[]>();
  /** 复用到租户实例的持久 HTTP Keep-Alive 连接池，消除每请求 TCP 握手。 */
  private readonly upstreamAgent = new HttpAgent({
    keepAlive: true,
    keepAliveMsecs: 30_000,
    maxSockets: 256,
    maxFreeSockets: 64,
  });
  /** 热路径实例行缓存（生产态 10s TTL，失败/401 立即失效），消除每请求 PG 查表。 */
  private readonly instanceRowCache = new Map<string, { row: InstanceRow; untilMs: number }>();
  private readonly instanceCacheTtlMs = process.env.NODE_ENV === "production" ? 10_000 : 0;

  private checkRedeemRateLimit(key: string): boolean {
    const now = Date.now();
    const cutoff = now - 10 * 60_000;
    const hits = (this.redeemAttempts.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= 10) {
      this.redeemAttempts.set(key, hits);
      return false;
    }
    hits.push(now);
    if (this.redeemAttempts.size > 4096) this.redeemAttempts.clear();
    this.redeemAttempts.set(key, hits);
    return true;
  }

  async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const hostname = hostnameOf(req.headers.host);
    if (!hostname) return writePlain(res, 400, "请求地址无效。");

    const user = await this.currentUser(req);
    if (!user) {
      // 浏览器在实例子域上没有会话时，回到 Spawner 登录；不透露实例信息。
      res.writeHead(303, { location: `${this.config.publicBaseUrl}/login`, "cache-control": "no-store" });
      res.end();
      return;
    }

    this.track(user.userId, res);
    // 积分桥：在解析实例之前应答，不把请求送进容器。
    const creditsRoute = matchCreditsBridge(req.method ?? "GET", new URL(req.url ?? "/", "http://local").pathname);
    if (creditsRoute) {
      await this.serveCreditsBridge(creditsRoute, user, req, res);
      return;
    }

    // 商机雷达桥：同积分桥，在解析实例之前应答；写操作要求同源 Origin。
    if (new URL(req.url ?? "/", "http://local").pathname.startsWith(RADAR_BRIDGE_PREFIX)) {
      const origin = req.headers.origin;
      if (!this.sameDocumentOrigin(req)) return writeJson(res, 403, { error: "forbidden" });
      if (this.radarRemote) {
        await this.radarRemote.forwardBridge(user, req, res, {
          ip: clientIp(req, this.config),
          originVerified: Boolean(origin) && this.sameDocumentOrigin(req),
        });
        return;
      }
      await serveRadarBridge(this.radar, {
        user,
        ip: clientIp(req, this.config),
        originVerified: Boolean(origin) && this.sameDocumentOrigin(req),
      }, req, res, this.logger);
      return;
    }

    // PPT 工作区桥：反代到平台侧服务，按会话用户注入隔离头；写方法要求同源 Origin。
    {
      const pathname = new URL(req.url ?? "/", "http://local").pathname;
      if (pathname === "/__yx/photo-deck") {
        res.writeHead(301, { location: "/__yx/photo-deck/", "cache-control": "no-store" });
        res.end();
        return;
      }
      if (pathname.startsWith(PHOTO_DECK_BRIDGE_PREFIX)) {
        const method = req.method ?? "GET";
        if (method !== "GET" && method !== "HEAD" && !this.sameDocumentOrigin(req)) {
          writeJson(res, 403, { error: "forbidden" });
          return;
        }
        await servePhotoDeckBridge(this.config.photoDeckUpstream, this.config.photoDeckInternalSecret, user, req, res);
        return;
      }
    }

    // 灵感图镜像桥：实例在隔离网络无外网，插件直连 GitHub 取图必然 502；
    // 控制面把两个公开案例库的图整库镜像在本机，同源直接发本地文件。
    {
      const pathname = new URL(req.url ?? "/", "http://local").pathname;
      const m = /^\/__yx\/inspiration-image\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (m && req.method === "GET") {
        await this.serveInspirationImage(m[1] ?? "", m[2] ?? "", req, res);
        return;
      }
    }

    // 平台登出桥：实例子域的所有路径本来都会转发进容器，浏览器够不到主站 /logout；
    // 借代理桥在同源下完成登出——吊销会话、清 cookie、回主站登录页。
    if (req.method === "POST" && new URL(req.url ?? "/", "http://local").pathname === "/__yx/logout") {
      if (!this.sameDocumentOrigin(req)) {
        return writePlain(res, 403, "请求来源不被允许。");
      }
      const token = parseCookies(req.headers.cookie)[this.config.cookieName] ?? null;
      await this.auth.logout(token, { ip: clientIp(req, this.config) });
      res.writeHead(303, {
        location: `${this.config.publicBaseUrl}/login`,
        "set-cookie": clearSessionCookie(this.config),
        "cache-control": "no-store",
      });
      res.end();
      return;
    }

    let resolved: ReadyInstance | null;
    try {
      resolved = await this.resolveInstance(user, hostname);
    } catch (error) {
      if (isAppError(error)) {
        return writePlain(res, error.status, error.message);
      }
      this.logger(`HTTP 代理准备失败 host=${hostname} kind=${error instanceof Error ? error.name : "unknown"}`);
      return writePlain(res, 503, "工作台暂时不可用，请稍后重试。");
    }
    if (res.destroyed) return;
    if (!resolved) return writePlain(res, 404, "这个工作台不存在或已经删除。");

    const { row, session } = resolved;
    if (!this.sameOrigin(req, session)) {
      return writePlain(res, 403, "请求来源不被允许。");
    }

    this.manager.touch(row.id);
    this.manager.beginConnection(row.id);
    let ended = false;
    const done = () => {
      if (ended) return;
      ended = true;
      this.manager.endConnection(row.id);
    };
    res.on("close", done);

    const retryable = req.method === "GET" || req.method === "HEAD";
    try {
      if (req.method === "POST" && isRemoteEventResult(req.url)) {
        await this.answerRemoteEvent(req, res, row.id, session);
        return;
      }
      const a5Project = studentA5ProjectId(req.url);
      if (req.method === "POST" && a5Project) {
        const secret = process.env.YX_STUDENT_A5_BROWSER_PROOF_KEY?.trim();
        const pilot = process.env.YX_STUDENT_A5_PILOT_USER_ID?.trim();
        const origin = req.headers.origin;
        if (!secret || !pilot || user.userId !== pilot || row.user_id !== user.userId ||
            !user.tenantId || row.tenant_id !== user.tenantId ||
            !origin?.startsWith('https://') || !this.sameDocumentOrigin(req) ||
            req.headers['sec-fetch-site'] !== 'same-origin' ||
            req.headers['content-type']?.split(';')[0] !== 'application/json') {
          return writeJson(res, 403, {error:'student_a5_browser_required',message:'请在当前正式工作台发起插画生成'});
        }
        const raw = await readBody(req,8192).catch(()=>null);
        if(!raw) return writeJson(res,400,{error:'student_a5_request',message:'请核对生成请求'});
        let price:unknown;
        try { price=JSON.parse(raw.toString('utf8'))?.expectedPriceMinor; } catch {}
        const quote = this.credits && await Promise.all([this.credits.userPricing(),this.credits.summary(user.userId)])
          .then(([pricing,wallet])=>currentStudentA5Quote(pricing,wallet),()=>null);
        if (!quote) return writeJson(res,503,{error:'student_a5_price_unavailable',message:'暂时无法核对积分，未提交生成'});
        if (price!==quote.priceMinor) return writeJson(res,409,{error:'student_a5_price_changed',message:'插画积分已更新，请刷新后再试'});
        if (!quote.affordable) return writeJson(res,402,{error:'student_a5_credits_insufficient',message:'积分不足，未提交生成'});
        const proof=issueStudentA5BrowserProof(secret,user.tenantId,row.id,a5Project,raw,Date.now());
        if(!proof)return writeJson(res,503,{error:'student_a5_unavailable',message:'插画生成暂不可用'});
        const upstream = await this.forward(req,res,session,{raw,proof});
        this.stream(upstream,res);return;
      }
      const path = proofPath(req.url);
      if (path && req.method && req.headers['sec-fetch-site'] === 'same-origin' &&
          user.tenantId && row.tenant_id === user.tenantId && row.user_id === user.userId &&
          (retryable || (req.headers.origin?.startsWith('https://') && this.sameDocumentOrigin(req)))) {
        const raw = await readBody(req, 21 * 1024 * 1024).catch(() => null);
        if (!raw) return writePlain(res, 413, '请求过大。');
        const pin = this.config.instances.canary;
        const pilot = pin?.userId === row.user_id ? pin?.pilot : undefined;
        const proofKey = pilot ? pilot.browserProofKey : process.env.YX_BROWSER_PROOF_KEY?.trim();
        const signed = () => signBrowser(proofKey ?? '',
          user.tenantId!, row.id, req.method!, path, req.headers['content-type'] ?? '', raw);
        const browser = signed();
        if (!browser) return writePlain(res, 503, '工作台浏览器验证未配置。');
        const first = await this.forward(req, res, session, { raw, browser });
        if (first.statusCode === 401 && retryable) {
          const refreshed = await this.manager.refreshSession(row.id);
          if (refreshed) {
            first.resume();
            this.stream(await this.forward(req, res, refreshed, { raw, browser: signed()! }), res);
            return;
          }
        }
        this.stream(first, res, req.url);
        return;
      }
      const upgrade = this.radarUpgradeFor(req);
      let upstream = await this.forward(req, res, session);
      if (upstream.statusCode === 401 && retryable) {
        this.instanceRowCache.delete(hostname);
        this.logger(`实例 ${row.id} 上游 401，重换会话后重试一次`);
        const refreshed = await this.manager.refreshSession(row.id);
        if (refreshed) {
          upstream.resume();
          upstream = await this.forward(req, res, refreshed);
        }
      }
      if (upgrade && upstream.statusCode === 200 && !upstream.headers["content-encoding"] &&
          /^(application|text)\/javascript(?:;|$)/i.test(upstream.headers["content-type"] ?? "")) {
        await this.serveRadarBundle(upstream, res, upgrade, req.headers["if-none-match"]);
        return;
      }
      this.stream(upstream, res, req.url);
    } catch (error) {
      this.instanceRowCache.delete(hostname);
      this.logger(`实例 ${row.id} 代理失败 kind=${error instanceof Error ? error.name : "unknown"}`);
      if (!res.headersSent) writePlain(res, 502, "工作台连接中断，请刷新重试。");
      else res.destroy();
    } finally {
      if (!res.writableEnded) res.once("finish", done);
    }
  }

  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const hostname = hostnameOf(req.headers.host);
    if (!hostname) {
      socket.destroy();
      return;
    }
    const user = await this.currentUser(req);
    if (!user) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    this.track(user.userId, socket);
    let resolved: ReadyInstance | null;
    try {
      resolved = await this.resolveInstance(user, hostname);
    } catch (error) {
      const status = isAppError(error) ? error.status : 503;
      socket.end(
        `HTTP/1.1 ${status} ${statusText(status)}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
      return;
    }
    if (socket.destroyed) return;
    if (!resolved) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const { row, session } = resolved;
    if (!this.sameOrigin(req, session)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }

    this.manager.touch(row.id);
    this.manager.beginConnection(row.id);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      this.manager.endConnection(row.id);
    };

    try {
      const api = await this.manager.issueApiCookie(row.id);
      if (socket.destroyed) return;
      if (!api) throw new Error("无法获取 API Cookie");
      const live = this.liveApiCookies.get(row.id) ?? new Set<string>();
      this.liveApiCookies.set(row.id, live);
      live.add(api.apiCookie);
      socket.once("close", () => {
        live.delete(api.apiCookie);
        if (live.size === 0 && this.liveApiCookies.get(row.id) === live) this.liveApiCookies.delete(row.id);
      });
      await this.upgrade(req, socket, head, session, api.apiCookie);
    } catch (error) {
      this.logger(`实例 ${row.id} WebSocket 代理失败 kind=${error instanceof Error ? error.name : "unknown"}`);
      if (!socket.destroyed) {
        // 该用户、该实例或上游拒绝时保留真实语义，其余按网关错误处理。
        const status = isAppError(error) ? error.status : 502;
        socket.end(
          `HTTP/1.1 ${status} ${statusText(status)}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
      }
    } finally {
      socket.once("close", finish);
      if (socket.destroyed) finish();
    }
  }

  // ── 转发 ────────────────────────────────────────────────────────

  private radarUpgradeFor(req: IncomingMessage): Buffer | null {
    return req.method === "GET" && req.url?.startsWith("/plugins/?") &&
      req.url.includes("dsh-study-radar") ? this.radarUpgrade : null;
  }

  private forward(
    req: IncomingMessage,
    res: ServerResponse,
    session: RuntimeSessionView,
    buffered?: {raw:Buffer;proof?:string;browser?:string},
  ): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const headers = this.requestHeaders(req, session.publicAuthority, session.pageCookie);
      if (this.radarUpgradeFor(req)) {
        delete headers["if-none-match"];
        delete headers["if-modified-since"];
      }
      if (buffered) {
        delete headers["transfer-encoding"];
        headers["content-length"]=String(buffered.raw.length);
        if (buffered.proof) headers[studentA5ProofHeader] = buffered.proof;
        if (buffered.browser) headers[browserHeader] = buffered.browser;
      }
      const upstream = httpRequest(
        {
          host: session.endpoint.host,
          port: session.endpoint.port,
          method: req.method,
          path: req.url,
          headers,
          agent: this.upstreamAgent,
        },
        (upstreamRes) => resolve(upstreamRes),
      );
      upstream.on("error", reject);
      req.on("aborted", () => upstream.destroy());
      if (buffered) upstream.end(buffered.raw);
      else req.pipe(upstream);
    });
  }

  /**
   * 转发「审批 / 提问的回答」。
   *
   * Harness 把审批请求经 WebSocket 下发，并且只接受同一个连接凭据发回的回答；
   * 浏览器的回答走的是普通 HTTP。用页面 Cookie 转发会被判成「另一个连接的回答」而拒绝
   * （HTTP 仍是 200，错误在响应体里），界面上就是点了「允许」之后审批框又弹回来。
   * 这里依次用该实例存活的 WebSocket 凭据发送，直到有一个不再被判成别人的回答。
   * 一个用户同时开多个标签页时会有多条 WebSocket，所以要逐个试。
   */
  private async answerRemoteEvent(
    req: IncomingMessage,
    res: ServerResponse,
    instanceId: string,
    session: RuntimeSessionView,
  ): Promise<void> {
    const body = await readBody(req, 64 * 1024);
    // 新连接排前面：正在看着审批框的通常是最近打开的那个标签页。
    const cookies = [...(this.liveApiCookies.get(instanceId) ?? [])].reverse();
    let last: BufferedResponse | null = null;
    for (const cookie of [...cookies, session.pageCookie]) {
      last = await this.sendBuffered(req, session, cookie, body);
      if (!isForeignPeerRejection(last.body)) break;
    }
    const answer = last!;
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(answer.headers)) {
      if (typeof value === "undefined") continue;
      const lower = name.toLowerCase();
      if (RESPONSE_SKIP.has(lower) || lower === "content-length") continue;
      headers[name] = value;
    }
    headers["content-length"] = String(answer.body.length);
    res.writeHead(answer.status, headers);
    res.end(answer.body);
  }

  private sendBuffered(
    req: IncomingMessage,
    session: RuntimeSessionView,
    cookie: string,
    body: Buffer,
  ): Promise<BufferedResponse> {
    return new Promise((resolve, reject) => {
      const headers = this.requestHeaders(req, session.publicAuthority, cookie);
      delete headers["transfer-encoding"];
      headers["content-length"] = String(body.length);
      const upstream = httpRequest(
        { host: session.endpoint.host, port: session.endpoint.port, method: "POST", path: req.url, headers, agent: this.upstreamAgent },
        (upstreamRes) => {
          const chunks: Buffer[] = [];
          let size = 0;
          upstreamRes.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 256 * 1024) { upstreamRes.destroy(new Error("response too large")); return; }
            chunks.push(chunk);
          });
          upstreamRes.on("end", () => resolve({ status: upstreamRes.statusCode ?? 502, headers: upstreamRes.headers, body: Buffer.concat(chunks) }));
          upstreamRes.on("error", reject);
        },
      );
      upstream.on("error", reject);
      upstream.end(body);
    });
  }

  private async serveRadarBundle(upstream: IncomingMessage, res: ServerResponse, current: Buffer, validator?: string) {
    const raw = await readBody(upstream, 32 * 1024 * 1024);
    const body = upgradeRadarBundle(raw, current);
    const headers = this.responseHeaders(upstream);
    if (!body) {
      res.writeHead(200, headers);
      res.end(raw);
      return;
    }
    for (const name of ["content-length", "content-md5", "digest", "content-digest", "repr-digest", "last-modified", "accept-ranges"]) {
      delete headers[name];
    }
    headers.etag = '"radar-' + createHash("sha256").update(body).digest("hex").slice(0, 24) + '"';
    headers["cache-control"] = /\bno-store\b/i.test(upstream.headers["cache-control"] ?? "") ? "private, no-store" : "private, no-cache";
    if (validator === headers.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, {
      ...headers,
      "content-length": String(body.length),
      "x-content-type-options": "nosniff",
    });
    res.end(body);
  }

  private responseHeaders(upstreamRes: IncomingMessage) {
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(upstreamRes.headers)) {
      if (!value) continue;
      if (RESPONSE_SKIP.has(name.toLowerCase())) continue;
      headers[name] = value;
    }
    return headers;
  }

  private stream(upstreamRes: IncomingMessage, res: ServerResponse, reqUrl?: string): void {
    const headers = this.responseHeaders(upstreamRes);
    // 对内容哈希命名的前端静态分片（如 /assets/index-AbCd1234.js 或 /plugins/.../foo-DZUHiCFg.js）
    // 升级为 1 年不可变私有缓存，二次访问 0ms 零往返；非哈希入口文件保持上游原缓存头不变。
    if (upstreamRes.statusCode === 200 && reqUrl) {
      const pathname = reqUrl.split("?")[0] ?? "";
      if (/^\/(?:assets|plugins)\/.*-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|svg|png|webp|jpg)$/.test(pathname)) {
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === "cache-control") delete headers[k];
        }
        headers["cache-control"] = "private, max-age=31536000, immutable";
      }
    }
    res.writeHead(upstreamRes.statusCode ?? 502, headers);
    res.flushHeaders();
    upstreamRes.pipe(res);
    upstreamRes.on("error", () => res.destroy());
    res.on("close", () => upstreamRes.destroy());
  }

  private upgrade(
    req: IncomingMessage,
    downstream: Duplex,
    head: Buffer,
    session: RuntimeSessionView,
    apiCookie: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const headers = this.requestHeaders(req, session.publicAuthority, apiCookie, true);
      headers.connection = "Upgrade";
      headers.upgrade = req.headers.upgrade ?? "websocket";
      const upstream = httpRequest({
        host: session.endpoint.host,
        port: session.endpoint.port,
        method: "GET",
        path: req.url,
        headers,
      });

      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      upstream.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
        if (settled || downstream.destroyed) {
          upstreamSocket.destroy();
          resolve();
          return;
        }
        settled = true;
        const lines = ["HTTP/1.1 101 Switching Protocols"];
        for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
          const name = upstreamRes.rawHeaders[i] ?? "";
          const value = upstreamRes.rawHeaders[i + 1] ?? "";
          if (!name || name.toLowerCase() === "set-cookie") continue;
          lines.push(`${name}: ${value}`);
        }
        downstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (upstreamHead.length > 0) downstream.write(upstreamHead);
        if (head.length > 0) upstreamSocket.write(head);

        const closeBoth = () => {
          upstreamSocket.destroy();
          downstream.destroy();
        };
        downstream.on("error", closeBoth);
        upstreamSocket.on("error", closeBoth);
        downstream.on("close", closeBoth);
        upstreamSocket.on("close", closeBoth);
        downstream.pipe(upstreamSocket);
        upstreamSocket.pipe(downstream);
        resolve();
      });

      upstream.on("response", (upstreamRes) => {
        upstreamRes.resume();
        const status = upstreamRes.statusCode ?? 502;
        const reason = status === 401 ? "Unauthorized" : status === 409 ? "Conflict" : "Bad Gateway";
        if (!settled) {
          settled = true;
          resolve();
        }
        if (!downstream.destroyed) {
          downstream.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        }
      });
      upstream.on("error", fail);
      downstream.on("error", () => upstream.destroy());
      downstream.on("close", () => upstream.destroy());
      upstream.end();
    });
  }

  private requestHeaders(
    req: IncomingMessage,
    authority: string,
    cookie: string,
    upgrade = false,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      const lower = name.toLowerCase();
      if (typeof value === "undefined") continue;
      if (REQUEST_SKIP.has(lower) || lower === browserHeader || lower === studentA5ProofHeader) continue;
      if (lower.startsWith("proxy-")) continue;
      if (upgrade && (lower === "sec-websocket-key" || lower === "sec-websocket-version" ||
          lower === "sec-websocket-protocol" || lower === "sec-websocket-extensions")) {
        headers[lower] = Array.isArray(value) ? value.join(", ") : value;
        continue;
      }
      if (!upgrade && lower.startsWith("sec-websocket-")) continue;
      headers[lower] = Array.isArray(value) ? value.join(", ") : value;
    }
    headers.host = authority;
    headers.cookie = cookie;
    if (!upgrade && isCrossSiteShellNavigation(req.method, req.url, headers)) {
      // 用户从别的网站或应用里点链接打开工作台。Harness 对「来源是别的网站」的请求一律 403
      //（页面上只有一个 forbidden），刷新也没用。这里的身份校验已经由平台会话完成，
      // 所以只对「打开首页」这一种顶层页面跳转，把来源标成用户直接打开；
      // 接口、WebSocket 和其他路径原样转发，仍由 Harness 拦截跨站请求。
      headers["sec-fetch-site"] = "none";
    }
    return headers;
  }

  // ── 身份与实例 ──────────────────────────────────────────────────

  private async currentUser(req: IncomingMessage): Promise<SessionUser | null> {
    const cookies = parseCookies(req.headers.cookie);
    return this.auth.currentUser(cookies[this.config.cookieName] ?? null);
  }

  /**
   * 灵感图镜像：只认白名单两个源；文件名严格限定字母数字与连字符，
   * 拼出来的路径必须仍在镜像根内（防穿越）。mime 按扩展名，缓存一年——
   * 上游仓库按 commit 固化，内容不会变。
   */
  private async serveInspirationImage(
    sourceId: string,
    caseId: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!this.sameDocumentOrigin(req)) return writeJson(res, 403, { error: "forbidden" });
    const root = this.config.inspirationMirrorDir;
    const file = root ? resolveInspirationImage(root, sourceId, caseId) : null;
    if (!file) return writeJson(res, 404, { error: "inspiration_image_not_found" });
    try {
      const st = await stat(file);
      if (!st.isFile()) {
        writeJson(res, 404, { error: "inspiration_image_not_found" });
        return;
      }
      const etag = `"insp-${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, {
          etag,
          "cache-control": "public, max-age=31536000, immutable",
        });
        res.end();
        return;
      }
      const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
      const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "application/octet-stream";
      res.writeHead(200, {
        "content-type": mime,
        "content-length": String(st.size),
        etag,
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      });
      const rs = createReadStream(file);
      rs.on("error", () => { if (!res.writableEnded) res.destroy(); });
      rs.pipe(res);
    } catch {
      writeJson(res, 404, { error: "inspiration_image_not_found" });
    }
  }

  /**
   * 积分桥。身份只认当前浏览器带来的平台会话；用户 A 只能读到自己的钱包。
   * 三条路径都是只读 GET，不接请求体，不转发，不做任何跨用户查找。
   */
  private async serveCreditsBridge(
    route: CreditsBridgeRoute,
    user: SessionUser,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!this.sameDocumentOrigin(req)) return writeJson(res, 403, { error: "forbidden" });
    const credits = this.credits;
    if (!credits) return writeJson(res, 503, { error: "credits_unavailable" });

    try {
      if (route === "summary") {
        const summary = await credits.summary(user.userId);
        const base = this.config.publicBaseUrl.replace(/\/+$/, "");
        writeJson(res, 200, { summary, links: { accountUrl: base ? `${base}/` : null } });
        return;
      }
      if (route === "transactions") {
        const url = new URL(req.url ?? "/", "http://local");
        const requested = Number(url.searchParams.get("limit") ?? 20);
        const limit = Number.isFinite(requested) ? Math.max(1, Math.min(100, Math.trunc(requested))) : 20;
        writeJson(res, 200, { entries: await credits.ledger(user.userId, limit) });
        return;
      }
      if (route === "redeem") {
        // 兑换是唯一的写操作：同源校验在上面已做；体只认 { code }，其余字段忽略。
        const body = await readJsonBody(req);
        const code = typeof body?.code === "string" ? body.code.trim() : "";
        if (!code) return writeJson(res, 400, { error: "invalid_request", message: "请输入兑换码。" });
        const ip = clientIp(req, this.config);
        if (!this.checkRedeemRateLimit(`u:${user.userId}`) || !this.checkRedeemRateLimit(`ip:${ip}`)) {
          return writeJson(res, 429, { error: "rate_limited", message: "兑换尝试过于频繁，请 10 分钟后再试。" });
        }
        try {
          const result = await credits.redeem(user, code, ip);
          writeJson(res, 200, { credits: result.credits, summary: result.summary });
        } catch (error) {
          if (isAppError(error) && error.code !== "internal_error") {
            writeJson(res, 400, { error: error.code, message: error.message });
          } else {
            throw error;
          }
        }
        return;
      }
      writeJson(res, 200, { pricing: await credits.userPricing() });
    } catch (error) {
      // 数据库暂时不可用时给出可重试的诚实状态，不回传内部错误详情。
      this.logger(`积分桥失败 path=${route} kind=${error instanceof Error ? error.name : "unknown"}`);
      writeJson(res, 503, { error: "credits_unavailable" });
    }
  }

  /** 积分桥是浏览器的同源读取：有 Origin 时必须与当前实例 authority 一致。 */
  private sameDocumentOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return normalizeAuthority(new URL(origin).host) === normalizeAuthority(req.headers.host ?? "");
    } catch {
      return false;
    }
  }

  private sameOrigin(req: IncomingMessage, session: RuntimeSessionView): boolean {
    const expected = normalizeAuthority(session.publicAuthority);
    const host = normalizeAuthority(req.headers.host ?? "");
    if (host !== expected) return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const url = new URL(origin);
      return normalizeAuthority(url.host) === expected;
    } catch {
      return false;
    }
  }

  private async resolveInstance(user: SessionUser, hostname: string): Promise<ReadyInstance | null> {
    let row: InstanceRow | null = null;
    const now = Date.now();
    if (this.instanceCacheTtlMs > 0) {
      const hit = this.instanceRowCache.get(hostname);
      if (hit && hit.untilMs > now) row = hit.row;
      else if (hit) this.instanceRowCache.delete(hostname);
    }
    if (!row) {
      row = await this.repo.findByHost(hostname);
      if (row && this.instanceCacheTtlMs > 0 && (row.status === "ready" || row.status === "idle")) {
        if (this.instanceRowCache.size >= 512) {
          const oldest = this.instanceRowCache.keys().next().value;
          if (oldest !== undefined) this.instanceRowCache.delete(oldest);
        }
        this.instanceRowCache.set(hostname, { row, untilMs: now + this.instanceCacheTtlMs });
      }
    }
    if (!row || row.status === "destroyed") return null;
    if (row.user_id !== user.userId) {
      throw new AppError("forbidden", { message: "这个工作台不属于当前账号。" });
    }

    let session = this.manager.getRuntimeSession(row.id);
    if (row.status !== "ready" && row.status !== "idle") {
      const outcome = await this.manager.ensureInstance({ userId: user.userId, tenantId: user.tenantId });
      row = (await this.repo.findById(outcome.instance.id)) ?? row;
      session = this.manager.getRuntimeSession(row.id);
    }
    if (!session) {
      session = await this.manager.refreshSession(row.id);
    }
    if (!session) {
      const outcome = await this.manager.ensureInstance({ userId: user.userId, tenantId: user.tenantId });
      row = (await this.repo.findById(outcome.instance.id)) ?? row;
      session = this.manager.getRuntimeSession(row.id);
    }
    if (!session) return null;
    return { row, session };
  }
}

/**
 * 是否是「从别的网站跳转过来、只为打开工作台首页」的顶层页面导航。
 * 条件故意收得很紧：GET、路径正好是 /、不带查询参数、浏览器声明是整页导航到文档。
 * 这种请求只会拿到页面外壳，不执行任何操作。
 */
export function isCrossSiteShellNavigation(
  method: string | undefined,
  url: string | undefined,
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const value = (name: string) => {
    const raw = headers[name];
    return (Array.isArray(raw) ? raw[0] : raw)?.trim().toLowerCase();
  };
  return method === "GET" && url === "/" &&
    value("sec-fetch-site") === "cross-site" &&
    value("sec-fetch-mode") === "navigate" &&
    value("sec-fetch-dest") === "document" &&
    value("origin") === undefined;
}

interface BufferedResponse {
  status: number;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

/** `/api/$events/result`（`$` 可能被浏览器编码成 %24）。 */
function isRemoteEventResult(url: string | undefined): boolean {
  if (!url) return false;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.split("?", 1)[0] ?? "");
  } catch {
    return false;
  }
  return pathname === "/api/$events/result";
}

/** Harness 表示「这个回答不属于当前连接」的两种说法；其余结果（成功或别的错误）原样返回。 */
function isForeignPeerRejection(body: Buffer): boolean {
  const text = body.toString("utf8");
  return text.includes("belongs to another Peer") || text.includes("identifies no active event stream");
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new AppError("invalid_request", { message: "请求内容过大。" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
