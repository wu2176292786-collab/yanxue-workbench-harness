/**
 * 方案初稿编排：校验项目/文件归属 → 核对 18 项解析是否齐全且签名最新 → 纯汇编 →
 * 在项目锁内递增修订并覆盖最新初稿 → 审计。全程离线，不调用任何模型。
 */
import { currentItemSignatures } from '../analysis/tasks.ts';
import { audit } from '../audit.ts';
import { BidHttpError } from '../errors.ts';
import { assertNotArchived, loadFileInProject, loadProject, requirePlainBody, type BidCaller, type BidServiceDeps } from '../service.ts';
import { withTaskLock } from '../tasks/locks.ts';
import { BID_ITEM_IDS, type BidAnalysisItem, type BidDraftView } from '../types.ts';
import { composeDraft, isUsableDraftItem, type DraftComposeItem } from './compose.ts';
import { readLatestDraft, writeLatestDraft } from './store.ts';

/** 解析结果只来自招标文件或澄清文件。 */
const DRAFT_SOURCE_ROLES: readonly string[] = ['tender', 'clarification'];

function toComposeItem(row: BidAnalysisItem): DraftComposeItem {
  return {
    itemId: row.itemId,
    status: row.status,
    resultJson: row.resultJson ?? null,
    resultMarkdown: row.resultMarkdown ?? null,
    editedBy: row.editedBy ?? null,
    revision: row.revision,
    inputSignature: row.inputSignature,
  };
}

/**
 * 生成并保存最新方案初稿。同一项目串行（`bid-project:<id>` 锁），修订号 = 上一个有效修订 + 1。
 * 任一解析项缺失、状态不是 success/edited、签名不是当前签名或结果不可用时，409 并在 payload.missing 列出。
 */
export async function generateDraft(deps: BidServiceDeps, ctx: BidCaller, projectId: string, body: unknown) {
  const project = await loadProject(deps, ctx, projectId);
  assertNotArchived(project);
  return withTaskLock(`bid-project:${project.id}`, async () => {
    // 锁内重读：等待期间项目可能被归档，解析结果也可能更新。
    const freshProject = await loadProject(deps, ctx, project.id);
    assertNotArchived(freshProject);
    const input = requirePlainBody(body);
    const file = await loadFileInProject(deps, ctx, freshProject, input.fileId);
    if (!DRAFT_SOURCE_ROLES.includes(file.role)) {
      throw new BidHttpError(400, 'invalid_field', '仅招标文件（tender）或澄清文件（clarification）可作为方案初稿的解析来源');
    }

    const sigs = currentItemSignatures(file.sha256);
    await deps.bidStore.markStale(freshProject.id, file.id, '', sigs);
    const rows = await deps.bidStore.listItems(freshProject.id, file.id, '');
    const byId = new Map(rows.map((row) => [row.itemId, row]));

    const items: DraftComposeItem[] = [];
    const missing: string[] = [];
    for (const id of BID_ITEM_IDS) {
      const row = byId.get(id);
      if (!row || (row.status !== 'success' && row.status !== 'edited') || row.inputSignature !== sigs[id]) {
        missing.push(id);
        continue;
      }
      const item = toComposeItem(row);
      if (!isUsableDraftItem(item)) {
        missing.push(id);
        continue;
      }
      items.push(item);
    }
    if (missing.length > 0) {
      throw new BidHttpError(409, 'bid_analysis_incomplete', '招标解析尚未全部完成或结果已过期，请先补齐全部 18 项解析结果后再生成方案初稿', { missing });
    }

    const composed = composeDraft({ projectName: freshProject.name, fileSha256: file.sha256, items });
    const previous = await readLatestDraft(deps.storage, freshProject.id);
    const draft: BidDraftView = {
      projectId: freshProject.id,
      fileId: file.id,
      revision: (previous?.revision ?? 0) + 1,
      generatedAt: Date.now(),
      title: composed.title,
      markdown: composed.markdown,
      sections: composed.sections,
      warnings: composed.warnings,
      inputSignature: composed.inputSignature,
    };
    try {
      await writeLatestDraft(deps.storage, draft);
    } catch (err) {
      console.error('[bid] draft storage put failed:', (err as Error).name);
      throw new BidHttpError(503, 'bid_store_unavailable', '方案初稿保存失败，请稍后重试');
    }
    await audit(deps.auditStore, {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      action: 'bid.draft.generate',
      targetType: 'bid_project',
      targetId: freshProject.id,
      detail: { fileId: file.id, revision: draft.revision, warnings: draft.warnings.length },
    });
    return { draft };
  });
}

/** 读取最新方案初稿；归档项目仍可读取。 */
export async function getLatestDraft(deps: BidServiceDeps, ctx: BidCaller, projectId: string) {
  const project = await loadProject(deps, ctx, projectId);
  const draft = await readLatestDraft(deps.storage, project.id);
  if (!draft) throw new BidHttpError(404, 'bid_draft_not_found', '尚无方案初稿，请先生成');
  return { draft };
}

/** 下载最新方案初稿全文（ASCII 文件名 bid-draft-r<revision>.md）。 */
export async function downloadLatestDraft(deps: BidServiceDeps, ctx: BidCaller, projectId: string): Promise<{ filename: string; markdown: string }> {
  const { draft } = await getLatestDraft(deps, ctx, projectId);
  return { filename: `bid-draft-r${draft.revision}.md`, markdown: draft.markdown };
}
