/** Private, single-host spool. Only the data server can derive a job from a confirmed row.
 * The offline worker has no platform credentials, network endpoint or rights to archive. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, realpathSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Resvg } from '@resvg/resvg-js';
import { anonKeyOf } from '../anon.ts';
import { actorOf } from '../browser-proof.ts';
import { FILES_DIR } from '../config.ts';
import { HttpError } from '../errors.ts';
import type { MaterialRow } from '../projects/store.ts';
import type { VisualDoc } from '../visual/model.ts';
import { letteredPng } from './banner-press.ts';
import { dualOffer, type DualOrder } from './dual-press.ts';
import { artworkEnabled } from './artwork.ts';
import { DEFAULT_PALETTE, expandNodes } from './compositor/compose.ts';
import { requiredFontFiles, FONT_REGISTRY } from './compositor/fonts.ts';
import { paletteFromSpec, PRINT_PIXEL_CAP } from './compositor/service.ts';
import { buildSvg } from './compositor/svgdoc.ts';
import { MATERIAL_TEMPLATES } from './compositor/templates.ts';
import { printContext, staleProof, type PrintRecipe } from './print-proof.ts';
import { MATERIAL_PROMPTS, modelTextMode } from './prompts.ts';
import { MATERIALS } from './materials.ts';
import type { StudioRouteCtx } from './routes.ts';

const day = 86400000;
const requireNode = createRequire(import.meta.url);
const unavailable = () => new HttpError(503, 'press_offline', '印刷服务未连接，请稍后重试。原图和清单已保留。');
const missing = () => new HttpError(404, 'press_missing', '印刷任务不存在或已过期');
function owner(req: FastifyRequest) {
  const scope = req.tenant?.sub
    ? ['tenant', req.tenant.sub, req.user?.id ?? null]
    : req.user
    ? ['account', req.user.id]
    : ['local', anonKeyOf(req)];
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex');
}
type Job = {
  id: string;
  item: string;
  state: string;
  context: string;
  fingerprint: string;
  spec: string;
  progress: number;
  updated: number;
  error: string | null;
  result: string | null;
};
const fields = 'id,item,state,context,fingerprint,spec,progress,updated,error,result';
function summary(job: Job, fresh: boolean, online: boolean) {
  const { width, height, pageScale, dpi, bleed, baseScan, engine, compensate, lines, bannerLayout } = JSON.parse(job.spec);
  const result = job.result ? JSON.parse(job.result) : {};
  const crop = result.crop;
  const active = job.state === 'queued' || job.state === 'running';
  return {
    id: job.id,
    state: fresh ? job.state : 'stale',
    progress: job.progress,
    ...(engine === 'dual-v1' ? { engine, compensate, hasType: lines > 0 } : {}),
    ...(bannerLayout ? {bannerLayout:true} : {}),
    active,
    online,
    width,
    height,
    pageScale,
    dpi,
    bleed,
    baseScan,
    crop,
    error: job.error,
    expiresAt: active ? null : job.updated + day,
    ...(typeof result.assetId === 'string' ? { asset: { id: result.assetId, url: result.assetUrl } } : {}),
  };
}

export function pressPlan(row: MaterialRow, visual: VisualDoc | null, recipe: PrintRecipe, bleed: number, dual?: DualOrder) {
  if (![0, 3, 5].includes(bleed)) throw new HttpError(400, 'bad_bleed', '出血只能选择 0、3 或 5 毫米');
  const { material, spec, placement, key } = printContext(recipe.projectId, row, visual, false, recipe.mode==='banner');
  const separate=recipe.mode==='banner';
  if (key !== recipe.contextKey || (separate ? !dual : recipe.mode !== 'standard') || row.id !== recipe.rowId) throw staleProof();
  const template = MATERIAL_TEMPLATES[material.id];
  const hd = dual?.dpi === 150;
  const dpi = hd ? 150 : material.minPpi;
  if (!template || !dpi) throw new HttpError(422, 'no_print_template', '当前物料没有印刷模板');
  const factor = placement.unit === 'cm' ? 10 : 1;
  const mmW = placement.w * factor,
    mmH = placement.h * factor;
  // The approved SVG retains its original coordinate system at either raster density.
  const vectorDpi = hd ? 75 : dpi;
  const trimW = Math.ceil((mmW * vectorDpi) / 25.4),
    trimH = Math.ceil((mmH * vectorDpi) / 25.4);
  const width = Math.ceil(((mmW + 2 * bleed) * dpi) / 25.4),
    height = Math.ceil(((mmH + 2 * bleed) * dpi) / 25.4);
  const offer = dual && dualOffer(material.id, placement, recipe);
  if (dual && (!offer || offer.reason || material.minPpi !== 75 ||
      (dual.dpi !== undefined && dual.dpi !== 75 && !hd) || (hd && (!offer.hd || dual.top !== 0 || dual.compensate)) ||
      bleed !== 3 || !Number.isInteger(dual.top) ||
      dual.top < 0 || dual.top > offer.maxTop || dual.compensate !== offer.compensate))
    throw new HttpError(422, 'dual_invalid', offer?.reason || '请重新确认条幅裁切位置、3 mm 出血和放大方式');
  if (Math.min(trimW, trimH) < 8 || (hd ? (width > 70902 || height > 5941) : !offer?.large && (Math.max(width, height) > 32000 || width * height > PRINT_PIXEL_CAP)))
    throw new HttpError(413, 'press_limit', '超出单页 1 亿像素或单边 32000 像素的限制，请分幅制作或使用矢量源稿');
  if (!dual && (width > recipe.sourceWidth * 16 || height > recipe.sourceHeight * 16))
    throw new HttpError(422, 'press_scale', '原底图需放大超过 16 倍，请换较大底图或用矢量稿');
  const palette = { ...DEFAULT_PALETTE, ...paletteFromSpec(visual?.spec) };
  const aspect = trimW / trimH;
  // 模型画字模式：文字由模型画进底图，制版不再叠加程序文字——衬底与文字层全空，
  // 工人只把超分底图铺进 PDF（空 outlines 走零条矢量路径，渲染链天然容忍）。
  const modelText = separate || modelTextMode();
  const scrims = modelText ? [] : expandNodes({ ...template, slots: [] }, spec.values, palette, aspect);
  const fields = MATERIAL_PROMPTS[material.id]!.fields;
  const layers = modelText
    ? []
    : template.slots.map((slot, i) => {
        const field = fields.find((f) => f.key === slot.field);
        if (field?.strategy !== 'text' && field?.strategy !== 'art')
          throw new HttpError(422, 'press_field', '模板与物料的文字策略不一致，请检查模板');
        return {
          id: field.strategy + '-' + field.key + '-' + i,
          nodes: expandNodes({ ...template, scrims: [], slots: [slot] }, spec.values, palette, aspect),
        };
      });
  const lines = separate ? 2 : layers.reduce((n, layer) => n + layer.nodes.length, 0);
  if (!lines && !modelText) throw new HttpError(422, 'press_blank', '没有可排入的文字，请核对清单');
  const svg = buildSvg({
    width: trimW,
    height: trimH,
    nodes: [],
    layers: [{ id: 'scrims', nodes: scrims }, ...layers],
  });
  const outlines = separate ? recipe.svg : new Resvg(svg, {
    font: {
      fontFiles: requiredFontFiles(),
      loadSystemFonts: false,
      defaultFontFamily: FONT_REGISTRY.find((f) => f.key === 'sans')!.family,
    },
  }).toString();
  if (/<text\b|<image\b/.test(outlines) || Buffer.byteLength(outlines) > 4 * 1024 * 1024)
    throw new HttpError(422, 'press_outline', '无法安全转曲，请检查文字与字体');
  const pageScale = Math.max(mmW, mmH) + bleed * 2 > 5080 ? 10 : 1;
  const plan = {
    ...(separate ? {bannerLayout:true} : {}),
    ...(dual ? { engine: 'dual-v1', dualTop: dual.top, compensate: dual.compensate } : {}),
    width,
    height,
    trimW,
    trimH,
    mmW,
    mmH,
    bleed,
    pageScale,
    dpi,
    lines,
    scrims: scrims.length,
    revision: recipe.revision,
    visualRevision: recipe.visualRevision,
    originalHash: recipe.originalHash,
    baseScan: recipe.baseScan,
  };
  return { plan, outlines };
}

export function registerPress(app: FastifyInstance, ctx: StudioRouteCtx) {
  const root = process.env.YX_PRESS_DIR?.trim();
  if (!root || !artworkEnabled()) return null;
  if (!isAbsolute(root)) throw Error('YX_PRESS_DIR must be an absolute private directory');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const files = existsSync(FILES_DIR) ? realpathSync(FILES_DIR) : resolve(FILES_DIR);
  if ((realpathSync(root) + sep).startsWith(files + sep))
    throw Error('YX_PRESS_DIR cannot be served as public files');
  const db: DatabaseSync = new (requireNode('node:sqlite').DatabaseSync)(join(root, 'press.db'));
  db.exec(readFileSync(new URL('../../artwork/press/schema.sql', import.meta.url), 'utf8'));
  app.addHook('onClose', async () => {
    db.close();
  });
  const online = () => !!db.prepare('SELECT 1 FROM worker WHERE heartbeat>?').get(Date.now() - 15000);
  const dualOnline = () => process.env.YX_PRESS_DUAL === 'on' && !!db.prepare(
    'SELECT 1 FROM dual_worker d JOIN worker w ON d.id=w.id AND d.heartbeat=w.heartbeat WHERE w.heartbeat>?'
  ).get(Date.now() - 15000);
  const fresh = (pid: string, row: MaterialRow, doc: VisualDoc | null, job: Job) => {
    try {
      return job.context === printContext(pid, row, doc, true, JSON.parse(job.spec).bannerLayout===true).key;
    } catch (e) {
      if (e instanceof HttpError) return false;
      throw e;
    }
  };
  // 与排队、下载使用相同的租户身份。探测只读 SQLite，不触发轮询归档。
  app.get('/api/studio/press/pending', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (!req.tenant?.sub || req.headers['x-yx-actor'] !== 'agent')
      throw new HttpError(403, 'tenant_required', '请从工作台查看任务。');
    const active = !!db.prepare("SELECT 1 FROM jobs WHERE owner=? AND state IN ('queued','running') LIMIT 1")
      .get(owner(req));
    return { active };
  });
  let composing = false;
  const path = '/api/projects/:id/studio/sheet/items/:rowId/press/:jobId';
  async function lookup(req: FastifyRequest, write: boolean) {
    const { id, rowId, jobId } = req.params as { id: string; rowId: string; jobId: string };
    const { project, projectStore } = await ctx.loadProject(req, id);
    if (write) {
      await ctx.assertProjectWrite(req, project);
      if (actorOf(req) !== 'user') throw new HttpError(403, 'user_only', '请在物料清单操作');
    }
    const job = db
      .prepare('SELECT ' + fields + ' FROM jobs WHERE owner=? AND project=? AND item=? AND id=? AND updated>?')
      .get(owner(req), id, rowId, jobId, Date.now() - day) as Job | undefined;
    if (!job) throw missing();
    const row = (await projectStore.listMaterials(id)).find((r) => r.id === rowId);
    if (!row) throw missing();
    const doc = ctx.visualStore ? await ctx.visualStore.get(id) : null;
    return { job, current: fresh(id, row, doc, job) };
  }
  app.post(path + '/cancel', async (req, reply) => {
    const { job } = await lookup(req, true);
    const result = db
      .prepare(
        "UPDATE jobs SET state='cancelled',updated=?,source=NULL,outlines=NULL WHERE id=? AND state IN ('queued','running')"
      )
      .run(Date.now(), job.id);
    if (!result.changes) throw new HttpError(409, 'press_finished', '印刷处理已结束，请刷新清单');
    return reply.header('Cache-Control', 'private, no-store').send({ cancelled: true });
  });
  app.get(path + '/:file', async (req, reply) => {
    const { job, current } = await lookup(req, false);
    if (!current) throw staleProof();
    const { file } = req.params as { file: string };
    const spec = JSON.parse(job.spec);
    const split = spec.bannerLayout && spec.dpi === 150;
    const dualPng = file === 'base-8k.png' && spec.engine === 'dual-v1';
    const rasterFile = split ? ['base-0.jpg', 'base-1.jpg'].includes(file) : file === 'base.jpg';
    const finished = file === 'banner-8k.png' && JSON.parse(job.spec).bannerLayout === true;
    if (job.state !== 'ready' || (!dualPng && !finished && !rasterFile && !['proof.pdf', 'type.svg'].includes(file))) throw missing();
    const { pageScale, bleed, mmW, mmH } = JSON.parse(job.spec);
    const name = 'press-' + job.id + (spec.bannerLayout ? '-' + spec.dpi + 'dpi' : '') + '-1to' + pageScale + '-bleed' + bleed + 'mm-' + file;
    reply
      .header('Content-Disposition', 'attachment; filename="' + name + '"')
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff');
    if (file === 'type.svg' || finished) {
      const rec = db.prepare('SELECT outlines FROM jobs WHERE id=?').get(job.id);
      if (typeof rec?.outlines !== 'string') throw missing();
      if (finished) {
        const base=join(root,job.id,'base-8k.png');
        if (!existsSync(base)) throw missing();
        if (composing) throw new HttpError(429,'banner_busy','正在合成高清图，请稍后再下载');
        composing=true;
        try {
          const png=await letteredPng(readFileSync(base),rec.outlines,7680,Math.round(7680*mmH/mmW));
          return reply.type('image/png').send(png);
        } finally { composing=false; }
      }
      const svg = rec.outlines.replace(
        /^<svg width="[^"]+" height="[^"]+"/,
        '<svg width="' + mmW + 'mm" height="' + mmH + 'mm"'
      );
      return reply.type('application/octet-stream').send(Buffer.from(svg));
    }
    const target = join(root, job.id, file);
    if (!existsSync(target)) throw missing();
    return reply.type(file === 'proof.pdf' ? 'application/pdf' : dualPng ? 'image/png' : 'image/jpeg').send(createReadStream(target));
  });
  /**
   * 制版完成的 PDF 归档进素材库。任务按物主哈希隔离，能列出任务的就是物主本人，
   * 所以这里用实时请求的身份写素材是吻合的；素材 id 由任务 id 确定性派生，
   * 并发或多次观察到同一个任务时收敛到同一份，绝不重复建档。
   * 归档失败（存储不可用、文件已被清理）不影响清单状态展示，下次轮询再试。
   */
  const archiveReady = async (req: FastifyRequest, job: Job, pid: string, materialId: string | undefined) => {
    if (!ctx.savePressPdf || job.state !== 'ready') return;
    let result: Record<string, unknown> = {};
    try {
      result = job.result ? JSON.parse(job.result) : {};
    } catch {
      return;
    }
    if (typeof result.assetId === 'string') return;
    const file = join(root, job.id, 'proof.pdf');
    if (!existsSync(file)) return;
    try {
      const spec = JSON.parse(job.spec);
      const asset = await ctx.savePressPdf(
        req,
        {
          jobId: job.id,
          projectId: pid,
          rowId: job.item,
          materialId: materialId ?? '',
          name: (MATERIALS.find((m) => m.id === materialId)?.name ?? materialId ?? '物料') +
            (spec.bannerLayout ? '-' + spec.dpi + 'DPI' : ''),
          bleed: spec.bleed,
          pageScale: spec.pageScale,
        },
        readFileSync(file)
      );
      const next = JSON.stringify({ ...result, assetId: asset.id, assetUrl: asset.url });
      db.prepare('UPDATE jobs SET result=? WHERE id=?').run(next, job.id);
      job.result = next;
    } catch {
      // 素材存储暂时不可用：清单上的任务状态不受影响，下一次轮询再归档。
    }
  };
  // 两个入口共用事务、限流和 24 小时复用策略。设计台按物料版本隔离，
  // 不进入原清单的按行查询、历史下载或自动归档。
  function queue(req:FastifyRequest, source:{project:string; item:string; contextKey:string; proofId:string},
    plan:object, input:Buffer, outlines:string) {
    const {project,item,contextKey,proofId}=source;
    const scope = owner(req), now = Date.now();
    const fingerprint = createHash('sha256')
      .update(proofId)
      .update(JSON.stringify(plan))
      .update(outlines)
      .digest('hex');
    db.exec('BEGIN IMMEDIATE');
    try {
      const last = db
        .prepare(
          'SELECT ' +
            fields +
            ' FROM jobs WHERE owner=? AND project=? AND item=? AND updated>? ORDER BY created DESC,rowid DESC LIMIT 1'
        )
        .get(scope, project, item, now - day) as Job | undefined;
      if (last && ['queued', 'running', 'ready'].includes(last.state)) {
        if (last.fingerprint === fingerprint) {
          db.exec('COMMIT');
          return summary(last, true, online());
        }
        if (last.state !== 'ready') throw new HttpError(409, 'press_busy', '这一行还有任务，请先停止或等待完成');
      }
      if (!online()) throw unavailable();
      const count = db
        .prepare("SELECT COUNT(*) AS n, SUM(owner=?) AS mine FROM jobs WHERE state IN ('queued','running')")
        .get(scope)!;
      const kept = db
        .prepare("SELECT COUNT(*) AS n FROM jobs WHERE state='ready' AND updated>?")
        .get(now - day)!;
      if (Number(count.n) >= 32 || Number(count.mine) >= 5 || Number(kept.n) >= 100)
        throw new HttpError(429, 'press_full', '印刷队列或临时存储已满，请稍后再试');
      const id = randomUUID();
      db.prepare(
        "INSERT INTO jobs(id,owner,project,item,context,fingerprint,created,updated,state,spec,source,outlines) VALUES(?,?,?,?,?,?,?,?,'queued',?,?,?)"
      ).run(
        id,
        scope,
        project,
        item,
        contextKey,
        fingerprint,
        now,
        now,
        JSON.stringify(plan),
        input,
        outlines
      );
      const job = db.prepare('SELECT ' + fields + ' FROM jobs WHERE id=?').get(id) as Job;
      db.exec('COMMIT');
      return summary(job, true, true);
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw e;
    }
  }

  return {
    online,
    dualOnline,
    deskOnline: () => !!db.prepare(
      'SELECT 1 FROM desk_worker d JOIN worker w ON d.id=w.id AND d.heartbeat=w.heartbeat WHERE w.heartbeat>?'
    ).get(Date.now()-15000),
    desk(req:FastifyRequest, pid:string, key:string) {
      const project = 'desk:'+pid;
      const lookup = () => db.prepare('SELECT '+fields+
        ' FROM jobs WHERE owner=? AND project=? AND item=? AND updated>? ORDER BY created DESC,rowid DESC LIMIT 1')
        .get(owner(req),project,key,Date.now()-day) as Job | undefined;
      return {
        current() {
          const job = lookup();
          return job && summary(job,true,online());
        },
        enqueue(plan:object, png:Buffer) {
          return queue(req,{project,item:key,contextKey:key,proofId:key},plan,png,'<svg xmlns="http://www.w3.org/2000/svg"/>');
        },
        pdf(id:unknown) {
          const job = lookup();
          if (!job || job.id!==id || job.state!=='ready') throw missing();
          const file = join(root,job.id,'proof.pdf');
          return {file,digest:JSON.parse(job.result ?? '{}').digest as unknown};
        },
      };
    },
    async list(req: FastifyRequest, pid: string, rows: MaterialRow[], doc: VisualDoc | null) {
      const all = db
        .prepare(
          'SELECT ' + fields + ' FROM jobs WHERE owner=? AND project=? AND updated>? ORDER BY created,rowid'
        )
        .all(owner(req), pid, Date.now() - day) as Job[];
      const byRow = new Map(all.map((j) => [j.item, j]));
      const materialOf = new Map(rows.map((r) => [r.id, r.materialId]));
      for (const job of all) {
        if (job.state === 'ready') await archiveReady(req, job, pid, materialOf.get(job.item));
      }
      const available = online();
      return new Map(
        rows.map((row) => {
          const j = byRow.get(row.id);
          return [row.id, j ? summary(j, fresh(pid, row, doc, j), available) : undefined] as const;
        })
      );
    },
    enqueue(
      req: FastifyRequest,
      row: MaterialRow,
      doc: VisualDoc | null,
      recipe: PrintRecipe,
      input: Buffer,
      bleed: number,
      dual?: DualOrder
    ) {
      if (dual && !dualOnline()) throw new HttpError(503, 'dual_offline', '双阶段印刷增强暂不可用，请重新核对原稿');
      const { plan, outlines } = pressPlan(row, doc, recipe, bleed, dual);
      return queue(req, {
        project:recipe.projectId, item:row.id, contextKey:recipe.contextKey, proofId:recipe.proofId,
      }, plan, input, outlines);
    },
  };
}
