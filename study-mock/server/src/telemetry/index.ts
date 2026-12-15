/**
 * 使用埋点：谁（用户 / Agent）对策划数据和物料清单做了什么操作、成了还是被哪条规则拦了。
 *
 * 用来回答「哪里不好用」「Agent 写的内容有多少被用户改掉」这类问题，代替凭感觉判断。
 * 只记元数据，不记内容：没有填写的文字、没有提示词、没有姓名电话；项目只记编号。
 * 写不进去不影响业务——埋点失败只打一行日志，请求照常返回。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import { actorOf } from '../browser-proof.ts';

export interface TelemetryEvent {
  at: number;
  tenantId: string | null;
  projectId: string | null;
  /** user = 带实例代理签名的浏览器请求；agent = 其余（见 ../browser-proof.ts）。 */
  actor: 'user' | 'agent';
  area: 'sheet' | 'planning' | 'studio' | 'ui';
  /** 操作名，例如 sheet.add、planning.confirm_stage、ui.generate_click。 */
  op: string;
  outcome: 'ok' | 'rejected' | 'error';
  /** 被拒绝时后端的错误码（规则名），例如 user_owned、revision_conflict。 */
  code: string | null;
  /** 数字和短枚举，不放自由文本。 */
  meta: Record<string, number | string | boolean>;
}

export interface TelemetrySink {
  record(event: TelemetryEvent): void;
  /** 某个租户（null = 单机数据）在一段时间内的事件。 */
  read(tenantId: string | null, since: number): TelemetryEvent[];
}

export class MemoryTelemetry implements TelemetrySink {
  readonly events: TelemetryEvent[] = [];
  record(event: TelemetryEvent): void { this.events.push(event); }
  read(tenantId: string | null, since: number): TelemetryEvent[] {
    return this.events.filter((e) => e.tenantId === tenantId && e.at >= since);
  }
}

/** 追加写的 JSONL：一行一个事件。不回放进内存，读的时候才扫文件（报表不是热路径）。 */
export class JsonlTelemetry implements TelemetrySink {
  private readonly filePath: string;
  constructor(filePath: string) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
  }
  record(event: TelemetryEvent): void {
    appendFileSync(this.filePath, `${JSON.stringify(event)}\n`);
  }
  read(tenantId: string | null, since: number): TelemetryEvent[] {
    if (!existsSync(this.filePath)) return [];
    const out: TelemetryEvent[] = [];
    for (const line of readFileSync(this.filePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as TelemetryEvent;
        if (event.tenantId === tenantId && event.at >= since) out.push(event);
      } catch { /* 进程被杀时最后一行可能只写了一半 */ }
    }
    return out;
  }
}

/** 路由想补充的数字（例如「这次用户改掉了几个 Agent 填的字段」）挂在请求上，由统一的钩子带走。 */
declare module 'fastify' {
  interface FastifyRequest { telemetryMeta?: Record<string, number | string | boolean> }
}
export function noteTelemetry(req: FastifyRequest, meta: Record<string, number | string | boolean>): void {
  req.telemetryMeta = { ...req.telemetryMeta, ...meta };
}

/** 请求对应哪个操作；不在这张表里的请求不记。读操作只记 Agent 的（看它有没有先读再改）。 */
const ROUTES: { method: string; pattern: RegExp; area: TelemetryEvent['area']; op: string; agentOnly?: boolean }[] = [
  { method: 'GET', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet$/, area: 'sheet', op: 'sheet.read', agentOnly: true },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/items$/, area: 'sheet', op: 'sheet.add' },
  { method: 'PATCH', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/items\/[^/]+$/, area: 'sheet', op: 'sheet.edit' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/items\/[^/]+\/confirm$/, area: 'sheet', op: 'sheet.confirm' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/confirm$/, area: 'sheet', op: 'sheet.confirm_all' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/items\/[^/]+\/reopen$/, area: 'sheet', op: 'sheet.reopen' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/items\/[^/]+\/prompt$/, area: 'sheet', op: 'sheet.request_generation' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/runs$/, area: 'sheet', op: 'sheet.approve_run' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/studio\/sheet\/runs\/[^/]+\/cancel$/, area: 'sheet', op: 'sheet.cancel_run' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/materials\/[^/]+\/complete$/, area: 'sheet', op: 'sheet.archive' },
  { method: 'DELETE', pattern: /^\/api\/projects\/([^/]+)\/materials\/[^/]+$/, area: 'sheet', op: 'sheet.remove' },
  { method: 'POST', pattern: /^\/api\/studio\/prompt$/, area: 'studio', op: 'studio.prompt' },
  { method: 'GET', pattern: /^\/api\/projects\/([^/]+)\/planning$/, area: 'planning', op: 'planning.read', agentOnly: true },
  { method: 'PATCH', pattern: /^\/api\/projects\/([^/]+)\/planning$/, area: 'planning', op: 'planning.edit' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/stages\/[^/]+\/confirm$/, area: 'planning', op: 'planning.confirm_stage' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/stages\/[^/]+\/reopen$/, area: 'planning', op: 'planning.reopen_stage' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/ahead$/, area: 'planning', op: 'planning.allow_ahead' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/restore$/, area: 'planning', op: 'planning.restore' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/suggestions$/, area: 'planning', op: 'planning.suggest' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/suggestions\/[^/]+\/decision$/, area: 'planning', op: 'planning.decide_suggestion' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/artifacts$/, area: 'planning', op: 'planning.register_artifact' },
  { method: 'POST', pattern: /^\/api\/projects\/([^/]+)\/planning\/review$/, area: 'planning', op: 'planning.record_review' },
  { method: 'PATCH', pattern: /^\/api\/projects\/([^/]+)\/planning\/handbooks(?:\/[^/]+)?$/, area: 'planning', op: 'planning.edit_handbook' },
];

/** 界面上报的事件：名字和字段都是白名单，别的一律拒绝。 */
const UI_EVENTS: Record<string, readonly string[]> = {
  'ui.generate_click': ['materialId', 'fromSheet', 'smart'],
  'ui.hand_over_run': ['rows'],
  // 从清单出现待确认的行，到用户点确认，隔了多久：间隔极短说明没看就点了。
  'ui.sheet_confirm_click': ['msSinceShown', 'all', 'rows'],
  'ui.sheet_open_row': ['state'],
  'ui.ask_agent': ['stage', 'kind', 'result'],
  'ui.stage_view': ['stage'],
};

export interface TelemetryCtx {
  sink?: TelemetrySink;
  tenantIdOf(req: FastifyRequest): string | null;
  now?: () => number;
}

export function registerTelemetry(app: FastifyInstance, ctx: TelemetryCtx): void {
  const now = ctx.now ?? (() => Date.now());
  const sink = ctx.sink;
  const safe = (event: TelemetryEvent) => {
    try { sink?.record(event); } catch (error) { console.error('[telemetry] write failed:', error instanceof Error ? error.message : 'unknown'); }
  };

  if (sink) {
    app.addHook('onSend', async (req, reply, payload) => {
      const path = req.url.split('?')[0]!;
      const route = ROUTES.find((r) => r.method === req.method && r.pattern.test(path));
      if (!route) return payload;
      const actor = actorOf(req);
      if (route.agentOnly && actor !== 'agent') return payload;
      const status = reply.statusCode;
      let code: string | null = null;
      if (status >= 400) {
        try { code = String((JSON.parse(String(payload)) as { error?: unknown }).error ?? `http_${status}`); } catch { code = `http_${status}`; }
      }
      const body = typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {};
      safe({
        at: now(), tenantId: ctx.tenantIdOf(req), projectId: route.pattern.exec(path)?.[1] ?? (typeof body.projectId === 'string' ? body.projectId : null),
        actor, area: route.area, op: route.op,
        outcome: status < 400 ? 'ok' : status < 500 ? 'rejected' : 'error', code,
        meta: req.telemetryMeta ?? {},
      });
      return payload;
    });
  }

  app.post('/api/telemetry/ui', async (req) => {
    const body = typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {};
    const name = typeof body.event === 'string' ? body.event : '';
    const allowed = UI_EVENTS[name];
    if (!allowed) throw new HttpError(400, 'unknown_event', `不认识的界面事件 ${name || '（空）'}`);
    const meta: Record<string, number | string | boolean> = {};
    const raw = typeof body.meta === 'object' && body.meta !== null ? body.meta as Record<string, unknown> : {};
    for (const key of allowed) {
      const value = raw[key];
      if (typeof value === 'number' && Number.isFinite(value)) meta[key] = Math.round(value);
      else if (typeof value === 'boolean') meta[key] = value;
      // 字符串只收短的标识符（物料 id、阶段名），不收自由文本。
      else if (typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,40}$/.test(value)) meta[key] = value;
    }
    const projectId = typeof body.projectId === 'string' && /^p_[A-Za-z0-9]{1,40}$/.test(body.projectId) ? body.projectId : null;
    safe({ at: now(), tenantId: ctx.tenantIdOf(req), projectId, actor: 'user', area: 'ui', op: name, outcome: 'ok', code: null, meta });
    return { ok: true };
  });

  /** 当前租户最近若干天的汇总。只有数字，没有任何内容。 */
  app.get('/api/telemetry/summary', async (req) => {
    if (!sink) throw new HttpError(503, 'telemetry_unavailable', '埋点没有开启');
    const days = Math.min(90, Math.max(1, Number((req.query as { days?: string }).days ?? 7) || 7));
    return summarize(sink.read(ctx.tenantIdOf(req), now() - days * 86_400_000), days);
  });
}

export function summarize(events: TelemetryEvent[], days: number) {
  const ops: Record<string, { user: number; agent: number; rejected: number }> = {};
  const rejections: Record<string, { user: number; agent: number }> = {};
  let agentFieldsWritten = 0;
  let agentFieldsOverwrittenByUser = 0;
  const confirmDelays: number[] = [];
  for (const e of events) {
    const op = ops[e.op] ??= { user: 0, agent: 0, rejected: 0 };
    op[e.actor] += 1;
    if (e.outcome === 'rejected') {
      op.rejected += 1;
      const r = rejections[e.code ?? 'unknown'] ??= { user: 0, agent: 0 };
      r[e.actor] += 1;
    }
    if (e.outcome === 'ok') {
      if (typeof e.meta.agentFieldsWritten === 'number') agentFieldsWritten += e.meta.agentFieldsWritten;
      if (typeof e.meta.agentFieldsOverwritten === 'number') agentFieldsOverwrittenByUser += e.meta.agentFieldsOverwritten;
    }
    if (e.op === 'ui.sheet_confirm_click' && typeof e.meta.msSinceShown === 'number') confirmDelays.push(e.meta.msSinceShown);
  }
  confirmDelays.sort((a, b) => a - b);
  return {
    days, events: events.length, projects: new Set(events.map((e) => e.projectId).filter(Boolean)).size,
    ops, rejections,
    sheet: {
      agentFieldsWritten, agentFieldsOverwrittenByUser,
      /** Agent 填的字段里，后来被用户改掉或清空的比例；Agent 还没填过任何字段时为 null。 */
      agentOverwriteRate: agentFieldsWritten > 0 ? Math.round((agentFieldsOverwrittenByUser / agentFieldsWritten) * 1000) / 1000 : null,
    },
    confirm: {
      clicks: confirmDelays.length,
      medianMs: confirmDelays.length ? confirmDelays[Math.floor(confirmDelays.length / 2)]! : null,
      /** 2 秒内就点了确认的次数：多半没看内容。 */
      under2s: confirmDelays.filter((ms) => ms < 2000).length,
    },
  };
}
