import { HttpError } from '../../errors.ts';
import { assertAssets, appendVersion, itemCommands, items, readDesign } from './items.ts';
import type { DeskCommands } from './types.ts';

// 账号只作前置条件，身份与写权限始终取自当前请求。
export const recoveryCommands: DeskCommands = {
  copyDraft(ctx, {itemId, version, design, expectedActorId}) {
    if (expectedActorId !== ctx.access.actorId) throw new HttpError(403,'actor_changed','登录账号已变更');
    const item = items(ctx.state).find(i => i.id === itemId && !i.removedAt);
    const source = item?.versions.find(v => v.version === version);
    if (!item || !source) throw new HttpError(409,'version_unavailable','原稿版本不可用');
    assertAssets(ctx,source.design);
    const draft = readDesign(ctx,design);
    itemCommands.createItem!(ctx,{materialId:item.materialId, sizeIndex:item.sizeIndex});
    const copy = items(ctx.state).at(-1)!;
    copy.quantity = item.quantity;
    copy.perStudent = item.perStudent;
    if (source.facts) copy.versions[0]!.facts=source.facts;
    appendVersion(ctx,copy,draft);
  },
};
