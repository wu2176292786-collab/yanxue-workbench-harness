import { randomUUID } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import { defaultSizeIndex, MATERIAL_BY_ID } from '../materials.ts';
import type { DeskCommands, DeskContext, DeskAsset } from './types.ts';

export type AssetRef = Pick<DeskAsset, 'id' | 'version' | 'ownerId'>;
export interface Design {
  title: string;
  background: AssetRef | null;
}
export interface DesignVersion {
  version: number;
  authorId: string;
  createdAt: number;
  design: Design;
  blocked?: boolean;
}
export interface DeskItem {
  id: string;
  number: number;
  rowId: string | null;
  materialId: string;
  sizeIndex: number;
  quantity: number;
  name: string;
  status: 'pending' | 'editing' | 'review' | 'locked';
  versions: DesignVersion[];
  removedAt: number | null;
}
export const current = (item: DeskItem) => item.versions.at(-1)!;

export function items(state: DeskContext['state']) {
  return (state.items ?? []) as DeskItem[];
}

export function getItem(ctx: DeskContext, itemId: unknown, version: unknown) {
  const item = items(ctx.state).find(i => i.id === itemId && !i.removedAt);
  if (!item) throw new HttpError(409, 'item_unavailable', '此件已移除或不属于当前项目');
  if (version !== current(item).version) throw new HttpError(409, 'version_conflict', '此件已有新版本，请核对修改');
  return item;
}

export function assertEditable(item: DeskItem) {
  if (item.removedAt || (item.status !== 'pending' && item.status !== 'editing')) {
    throw new HttpError(409, 'item_readonly', '此件暂不可修改，请核对审稿和定稿状态');
  }
}

function visible(assets: DeskAsset[], design: Design) {
  const ref = design.background;
  return !ref || assets.some(a => a.id === ref.id && a.ownerId === ref.ownerId && a.version === ref.version);
}

export function assertAssets(ctx: DeskContext, design: Design) {
  if (!visible(ctx.assets, design)) {
    throw new HttpError(409, 'asset_unavailable', '素材已变更或失去使用权限，请重新核对');
  }
}

// 仅处理响应快照。不能把脱敏结果写回原历史。
export function redactItems(state: DeskContext['state'], assets: DeskAsset[]) {
  for (const item of items(state)) {
    item.versions = item.versions.map(v => visible(assets, v.design) ? v : {
      version: v.version, authorId: v.authorId, createdAt: v.createdAt, blocked: true,
      design: {title: '', background: null},
    });
  }
}

export function readDesign(ctx: DeskContext, input: unknown): Design {
  const data = input as Partial<Design> | null;
  if (typeof data?.title !== 'string' || data.title.length > 200 ||
      (data.background !== null && typeof data.background !== 'object')) {
    throw new HttpError(400, 'invalid_design', '请核对标题与底图');
  }
  const ref = data.background;
  const design = {title: data.title, background: ref && {id: ref.id, version: ref.version, ownerId: ref.ownerId}};
  assertAssets(ctx, design);
  return design;
}

export function appendVersion(ctx: DeskContext, item: DeskItem, design: Design) {
  assertEditable(item);
  assertAssets(ctx, current(item).design);
  assertAssets(ctx, design);
  const next = {version: current(item).version + 1, authorId: ctx.access.actorId, createdAt: ctx.now, design};
  item.versions.push(next);
  item.status = 'editing';
  ctx.state.recentId = item.id;
  return next;
}

export const itemCommands: DeskCommands = {
  createItem(ctx, { materialId = 'poster', sizeIndex, rowId }) {
    const material = materialId === 'poster' && MATERIAL_BY_ID.get(materialId);
    if (material && sizeIndex === undefined) sizeIndex = defaultSizeIndex(material);
    if (!material || typeof sizeIndex !== 'number' || !Number.isInteger(sizeIndex) || !material.sizes[sizeIndex]) {
      throw new HttpError(400, 'invalid_item', '请选择适用的物料和规格');
    }
    const all = items(ctx.state);
    // 仅引用获准项目中的原行。独立新增与移除均不改写旧工作台清单或任务。
    const row = ctx.sheetRows.find(r => r.id === rowId && r.materialId === material.id);
    if (rowId != null && !row) throw new HttpError(400, 'invalid_row', '请核对来源清单');
    if (row && all.some(i => i.rowId === row.id && !i.removedAt)) {
      throw new HttpError(409, 'duplicate_row', '此行已有设计，请打开原稿');
    }
    all.push({
      id: randomUUID(), number: all.length + 1, name: material.name, materialId: material.id, sizeIndex,
      rowId: row?.id ?? null, quantity: row?.quantity ?? 1, status: 'pending', removedAt: null,
      versions: [{version: 0, authorId: ctx.access.actorId, createdAt: ctx.now, design: {title: '', background: null}}],
    });
    ctx.state.items = all;
  },
  removeItem(ctx, { itemId, version }) {
    const item = getItem(ctx, itemId, version);
    assertEditable(item);
    assertAssets(ctx, current(item).design);
    item.removedAt = ctx.now;
    if (ctx.state.recentId === item.id) {
      const remaining = items(ctx.state).filter(i => !i.removedAt && current(i).version > 0);
      ctx.state.recentId = remaining.sort((a,b) => current(b).createdAt - current(a).createdAt)[0]?.id ?? null;
    }
  },
  saveDraft(ctx, { itemId, version, design, expectedActorId }) {
    if (expectedActorId !== undefined && expectedActorId !== ctx.access.actorId) {
      throw new HttpError(403, 'actor_changed', '登录账号已变更');
    }
    appendVersion(ctx, getItem(ctx, itemId, version), readDesign(ctx, design));
  },
};
