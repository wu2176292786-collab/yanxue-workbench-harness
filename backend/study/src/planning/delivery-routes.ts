/**
 * 交付文件包路由（M1）：模板清单、单份 DOCX 导出、整包 ZIP、生成记录。
 *
 * - 受 Feature Flag `deliveryPack` 控制：关闭时一律 503，前端不出现入口。
 * - 审计记录受 `exportAudit` 控制（模板版本 + 数据版本）；整包在 `asyncExport` 开启时
 *   走异步任务骨架，关闭时回落同步导出（与 M0 同口径）。
 * - 权限与项目隔离沿用 routes.ts 的 load / assertProjectWrite 口径，这里不重复鉴权。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import type { PlanningDoc } from './model.ts';
import { actorOf } from '../browser-proof.ts';
import { isFeatureEnabled, type FeatureFlagsConfig } from '../features.ts';
import type { AuditStore } from './audit.ts';
import type { ExportJobQueue } from './export-jobs.ts';
import { assembleDelivery } from './delivery-fields.ts';
import { filterForRole } from './delivery-audience.ts';
import { DELIVERY_TEMPLATES, DELIVERY_TEMPLATE_BY_CODE } from './delivery-templates.ts';
import { buildDeliveryPack, deliveryFileName, renderDeliveryDocx, safeFile, type DeliveryRenderMeta } from './delivery-render.ts';
import { createDeliveryFileStore, digestOf, type DeliveryFileStore } from './delivery-files.ts';

export interface DeliveryRouteDeps {
  load: (req: FastifyRequest) => Promise<{ project: ProjectRecord; doc: PlanningDoc }>;
  flags: FeatureFlagsConfig;
  auditStore: AuditStore;
  jobQueue: ExportJobQueue;
  now: () => number;
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function registerDeliveryRoutes(app: FastifyInstance, deps: DeliveryRouteDeps): void {
  const { load, flags, auditStore, jobQueue, now } = deps;
  const fileStore: DeliveryFileStore = createDeliveryFileStore();

  const packOn = (tenantId: string | null) => isFeatureEnabled(flags, 'deliveryPack', tenantId);
  const auditOn = (tenantId: string | null) => isFeatureEnabled(flags, 'exportAudit', tenantId);
  const asyncOn = (tenantId: string | null) => isFeatureEnabled(flags, 'asyncExport', tenantId);

  const requirePack = (tenantId: string | null) => {
    if (!packOn(tenantId)) throw new HttpError(503, 'delivery_pack_off', '交付文件包未开启，当前不可用');
  };

  const recordAudit = (req: FastifyRequest, project: ProjectRecord, doc: PlanningDoc, artifactType: string, templateVersion: number | null, exported: boolean) => {
    if (!auditOn(project.tenantId)) return;
    auditStore.record({
      projectId: project.projectId, tenantId: project.tenantId, actor: actorOf(req),
      artifactType, dataRevision: doc.revision, templateVersion, exported,
    }, now());
  };

  const metaOf = (project: ProjectRecord, doc: PlanningDoc): DeliveryRenderMeta => ({
    projectName: project.name, generatedAt: now(), dataRevision: doc.revision,
  });

  /** 模板清单：按角色分组，标注每个模板所需字段的已填/缺失情况。 */
  app.get('/api/projects/:id/planning/delivery/templates', async (req) => {
    const { project, doc } = await load(req);
    requirePack(project.tenantId);
    const assembled = assembleDelivery(doc);
    const templates = DELIVERY_TEMPLATES.map((template) => {
      const view = filterForRole(assembled, template.role);
      const filledFields = template.requiredFields.filter((k) => view.fields[k]?.value !== null);
      const missingFields = template.requiredFields.filter((k) => view.fields[k]?.value === null);
      return {
        code: template.code, name: template.name, scenario: template.scenario, version: template.version,
        role: template.role, kind: template.kind, renderer: template.renderer, needsRoster: template.needsRoster,
        requiredFields: template.requiredFields, filledFields, missingFields,
      };
    });
    return { templates };
  });

  /** 本次项目的交付文件生成记录（进程内骨架）。 */
  app.get('/api/projects/:id/planning/delivery/files', async (req) => {
    const { project } = await load(req);
    requirePack(project.tenantId);
    return { records: fileStore.list(project.projectId) };
  });

  /** 整包 ZIP：asyncExport 开启时登记异步任务（骨架，未 done 不暴露下载地址）；关闭时同步打包。 */
  app.get('/api/projects/:id/planning/delivery/pack.zip', async (req, reply) => {
    const { project, doc } = await load(req);
    requirePack(project.tenantId);
    const meta = metaOf(project, doc);

    if (asyncOn(project.tenantId)) {
      const job = jobQueue.create({
        projectId: project.projectId, tenantId: project.tenantId, kind: 'delivery.pack.zip',
        inputRevision: doc.revision, templateVersion: null, triggeredBy: actorOf(req),
      }, now());
      return { job };
    }

    const { zip, entries, readme } = await buildDeliveryPack(doc, DELIVERY_TEMPLATES, meta);
    const dateCompact = new Date(meta.generatedAt + 8 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '');
    const packedName = `${safeFile(project.name)}_交付文件包_v${doc.revision}_${dateCompact}.zip`;
    for (const entry of entries) {
      fileStore.record({
        projectId: project.projectId, tenantId: project.tenantId, templateCode: entry.templateCode,
        templateVersion: entry.templateVersion, dataRevision: doc.revision, format: 'docx',
        actor: actorOf(req), fileRef: entry.fileName, digest: digestOf(entry.bytes),
        placeholders: entry.placeholders, checkStatus: entry.placeholders.length ? 'placeholder' : 'valid',
        exported: true,
      }, now());
    }
    const placeholders = [...new Set(entries.flatMap((e) => e.placeholders))];
    fileStore.record({
      projectId: project.projectId, tenantId: project.tenantId, templateCode: 'delivery.pack.zip',
      templateVersion: null, dataRevision: doc.revision, format: 'zip',
      actor: actorOf(req), fileRef: packedName, digest: digestOf(zip), placeholders,
      checkStatus: placeholders.length ? 'placeholder' : 'valid',
      exported: true, note: readme.slice(0, 300),
    }, now());
    recordAudit(req, project, doc, 'delivery.pack.zip', null, true);

    reply.header('content-type', 'application/zip');
    reply.header('content-disposition', `attachment; filename="delivery-pack.zip"; filename*=UTF-8''${encodeURIComponent(packedName)}`);
    return zip;
  });

  /** 单份模板导出 DOCX。 */
  app.get('/api/projects/:id/planning/delivery/:template', async (req, reply) => {
    const { project, doc } = await load(req);
    requirePack(project.tenantId);
    const { template: code } = req.params as { template: string };
    const template = DELIVERY_TEMPLATE_BY_CODE.get(code);
    if (!template) throw new HttpError(404, 'delivery_template_not_found', '没有这种交付文件模板');

    const assembled = assembleDelivery(doc);
    const view = filterForRole(assembled, template.role);
    const meta = metaOf(project, doc);
    const bytes = await renderDeliveryDocx(template, view, meta);
    const fileName = deliveryFileName(template, meta);

    fileStore.record({
      projectId: project.projectId, tenantId: project.tenantId, templateCode: template.code,
      templateVersion: template.version, dataRevision: doc.revision, format: 'docx',
      actor: actorOf(req), fileRef: fileName, digest: digestOf(bytes),
      placeholders: view.missing, checkStatus: view.missing.length ? 'placeholder' : 'valid',
      exported: true,
    }, now());
    recordAudit(req, project, doc, `delivery:${template.code}`, template.version, true);

    reply.header('content-type', DOCX);
    reply.header('content-disposition', `attachment; filename="delivery-${template.code}.docx"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    return bytes;
  });
}
