import { palettes } from './palette.ts';
import { HttpError } from '../../errors.ts';
import type { DeskAsset, DeskCommands, DeskContext } from './types.ts';
import type { AssetRef } from './items.ts';
import type { Brief } from './brief.ts';

export interface Direction {
  scene?: 'river' | 'lights' | 'nature';
  /** 动态方向只继承排版几何，插画位是纯排版预览，不带场景画（ADR 0014）。 */
  art?: 'typography';
  /** 生成时归入的受控场景类型；保留在确认快照里供后续插画元件库使用。 */
  sceneType?: string;
  template: 'ridge' | 'orbit' | 'folio';
  name: string;
  title: string;
  subtitle: string;
  reason: string;
  composition: string;
  motif: string;
  hierarchy: string;
  font: 'serif' | 'sans';
  palette: [string, string, string];
}

/**
 * 旧的三张静态方向卡（海河漫游/津夜寻光/自然笔记）。新项目不再出现它们：
 * 保留这份遗产定义仅为已确认 VisualVersion 快照的对照参照——快照本身已存全部字段，
 * 渲染不读这里。确认命令另用 legacySceneOf 核对旧客户端回传的场景。
 */
export function legacyDirections({fields}: Brief): Direction[] {
  const title = fields.theme.value || fields.name.value;
  const subtitle = [fields.school.value, fields.location.value, fields.activityDate.value].filter(Boolean).join(' · ');
  return [
    {template:'ridge', scene:'river', name:'海河漫游', title, subtitle, font:'serif', palette:palettes.ridge,
      composition:'左上题名', motif:'钟楼与游船', hierarchy:'大宋体配小字',
      reason:'游船沿河穿过新旧建筑，适合用「'+title+'」串起沿途见闻。'},
    {template:'orbit', scene:'lights', name:'津夜寻光', title, subtitle, font:'sans', palette:palettes.orbit,
      composition:'聚焦光环', motif:'弯月与摩天轮', hierarchy:'粗黑体配金色副题',
      reason:'让灯火和倒影围住「'+title+'」，适合在远处一眼认出活动主题。'},
    {template:'folio', scene:'nature', name:'自然笔记', title, subtitle, font:'serif', palette:['#174e3a','#397548','#f8f6df'],
      composition:'两侧框景', motif:'叶脉与白鹭', hierarchy:'宋体题签与落款',
      reason:'用叶脉细节和水鸟姿态为「'+title+'」留下一页观察记录，适合引导学生写生。'},
  ];
}

export interface VisualVersion extends Direction {
  version: number;
  authorId: string;
  createdAt: number;
  briefVersion: string;
  reference: AssetRef | null;
  logo: AssetRef | null;
  blocked?: boolean;
}

export const visuals = (state: DeskContext['state']) => (state.visuals ?? []) as VisualVersion[];

function available(assets: DeskAsset[], ref: unknown) {
  const input = ref as Partial<AssetRef> | null;
  return assets.find(a => a.id === input?.id && a.version === input.version && a.ownerId === input.ownerId);
}

function readAsset(assets: DeskAsset[], ref: unknown) {
  if (ref === null) return null;
  const asset = available(assets, ref);
  if (!asset) throw new HttpError(409, 'visual_unavailable', '素材已变更或失去使用权限，请重读项目');
  const {id, ownerId, version} = asset;
  return {id, ownerId, version};
}

export function requireVisual(ctx: DeskContext, version: unknown) {
  const current = visuals(ctx.state).at(-1);
  if (!current || current.version !== version) {
    throw new HttpError(409, 'visual_changed', '请核对当前主视觉版本');
  }
  readAsset(ctx.assets, current.reference);
  readAsset(ctx.assets, current.logo);
  return current;
}

export function redactVisuals(state: DeskContext['state'], assets: DeskAsset[]) {
  for (const v of visuals(state)) {
    if ((v.reference && !available(assets,v.reference)) || (v.logo && !available(assets,v.logo))) {
      v.reference = v.logo = null;
      v.blocked = true;
    }
  }
}

// 旧方向卡的模板与场景对应关系。动态方向不带场景，但旧客户端仍按旧预览回传场景，
// 核对沿用这张遗产映射：回传场景与模板的旧对应不符，说明预览的是漂移前的旧卡。
const legacySceneOf: Record<Direction['template'], NonNullable<Direction['scene']>> = {
  ridge: 'river', orbit: 'lights', folio: 'nature',
};

export const visualCommands: DeskCommands = {
  confirmVisual({state,brief,assets,access,now,directions: cards,directionsFingerprint: currentPrint},
    {template,scene,briefVersion,previousVersion,reference,logo,directionsFingerprint: previewedPrint}) {
    if (access.role !== 'owner' && access.role !== 'admin') {
      throw new HttpError(403, 'visual_owner_only', '请由项目负责人确认主视觉');
    }
    const history = visuals(state);
    if (briefVersion !== brief.version || previousVersion !== history.length) {
      throw new HttpError(409, 'visual_changed', '活动资料或主视觉已变更，请重新核对');
    }
    // 方向内容指纹绑定确认与预览：客户端回传的指纹与本次解析的不一致，
    // 说明确认时看到的不是当前这批方向（例如另一台设备刚重新生成）。缺省则沿用旧行为不核对。
    if (previewedPrint!==undefined && previewedPrint!==currentPrint) {
      throw new HttpError(409,'visual_changed','方向已变化，请重新预览再确认');
    }
    const direction = (cards ?? []).find(d => d.template === template);
    if (!direction) throw new HttpError(400, 'invalid_direction', '请选择一个主视觉方向');
    // 旧客户端仅传模板，新客户端同时核对刚才预览的场景。动态方向没有场景，
    // 回传场景按模板在旧方向卡里的对应核对——对不上即客户端仍在用漂移前的旧预览。
    if (scene!==undefined && scene!==(direction.scene ?? legacySceneOf[direction.template]))
      throw new HttpError(409,'visual_changed','方向已变化，请重新预览再确认');
    history.push({...direction, version:history.length+1, authorId:access.actorId, createdAt:now,
      briefVersion:brief.version, reference:readAsset(assets, reference), logo:readAsset(assets, logo)});
    state.visuals = history;
  },
};
