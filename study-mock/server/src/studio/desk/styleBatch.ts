import { randomUUID } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import { appendVersion, assertAssets, assertEditable, current, getItem, items, visible } from './items.ts';
import { transfer, fields, type Field } from './transfer.ts';
import type { DeskCommands } from './types.ts';
import { illustrationOf } from './scenes.ts';
import { requireVisual } from './visual.ts';

type Target = {itemId:string; version:number};
type Batch = {id:string; authorId:string; targets:Target[]; changed:string[]; undoneAt?:number; restored?:string[]};

const visualSource = (visual:ReturnType<typeof requireVisual>) => ({...visual,illustration:illustrationOf(visual.sceneType),background:null});

function invalid(): never {
  throw new HttpError(400,'invalid_style_batch','请核对来源、选中范围和同步字段');
}

export const styleBatchCommands: DeskCommands = {
  applyStyleBatch(ctx,input) {
    const {targets,fields:chosen} = input;
    const source = input.source as Partial<Target>;
    if (!source || !Array.isArray(targets) || !targets.length || !Array.isArray(chosen) ||
        !chosen.length || chosen.some(f=>!fields.includes(f))) invalid();
    const {itemId,version} = source;
    const poster = itemId === undefined ? null : getItem(ctx,itemId,version);
    if (poster && (!version || poster.materialId !== 'poster')) invalid();
    const from = poster ? current(poster).design : visualSource(requireVisual(ctx,version));
    assertAssets(ctx,from);
    const batch = {id:randomUUID(),authorId:ctx.access.actorId,createdAt:ctx.now,
      source:{itemId,version}, fields:chosen as Field[], targets:[] as Target[], changed:[] as string[]};
    const seen = new Set<string>();
    for (const target of targets) {
      const item = getItem(ctx,target?.itemId,target?.version);
      if (item === poster || seen.has(item.id)) invalid();
      seen.add(item.id);
      assertEditable(item);
      assertAssets(ctx,current(item).design);
      batch.targets.push({itemId:item.id,version:current(item).version});
      const design = transfer(item,from,chosen);
      if (design === current(item).design) continue;
      appendVersion(ctx,item,design);
      batch.changed.push(item.id);
    }
    if (!batch.changed.length) invalid();
    const batches = (ctx.state.styleBatches ?? []) as Batch[];
    batches.push(batch);
    ctx.state.styleBatches = batches;
  },
  undoStyleBatch(ctx,{batchId}) {
    const batch = ((ctx.state.styleBatches ?? []) as Batch[]).find(b=>b.id===batchId && b.authorId===ctx.access.actorId);
    if (!batch || batch.undoneAt) throw new HttpError(409,'batch_unavailable','请核对可撤销的批次');
    batch.restored = [];
    for (const {itemId,version} of batch.targets) {
      const item = items(ctx.state).find(i=>i.id===itemId);
      if (!batch.changed.includes(itemId) || !item || item.removedAt || item.status!=='editing' ||
          current(item).version!==version+1 || !visible(ctx.assets,current(item).design)) continue;
      const prior = item.versions.find(v=>v.version===version);
      if (!prior || !visible(ctx.assets,prior.design)) continue;
      appendVersion(ctx,item,prior.design);
      batch.restored.push(itemId);
    }
    if (!batch.restored.length) throw new HttpError(409,'batch_unavailable','没有仍可恢复的物料');
    batch.undoneAt = ctx.now;
  },
};
