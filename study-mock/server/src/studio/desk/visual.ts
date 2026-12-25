import { palettes } from './palette.ts';
import { HttpError } from '../../errors.ts';
import type { DeskAsset, DeskCommands, DeskContext } from './types.ts';
import type { AssetRef } from './items.ts';
import type { Brief } from './brief.ts';

export interface Direction {
  scene?: 'river' | 'lights' | 'nature';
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

export function directions({fields}: Brief): Direction[] {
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

export const visualCommands: DeskCommands = {
  confirmVisual({state,brief,assets,access,now}, {template,scene,briefVersion,previousVersion,reference,logo}) {
    if (access.role !== 'owner' && access.role !== 'admin') {
      throw new HttpError(403, 'visual_owner_only', '请由项目负责人确认主视觉');
    }
    const history = visuals(state);
    if (briefVersion !== brief.version || previousVersion !== history.length) {
      throw new HttpError(409, 'visual_changed', '简报或主视觉已变更，请重新核对');
    }
    const direction = directions(brief).find(d => d.template === template);
    if (!direction) throw new HttpError(400, 'invalid_direction', '请选择一个主视觉方向');
    // 旧客户端仅传模板，新客户端同时核对刚才预览的场景。
    if (scene!==undefined && scene!==direction.scene)
      throw new HttpError(409,'visual_changed','方向已变化，请重新预览再确认');
    history.push({...direction, version:history.length+1, authorId:access.actorId, createdAt:now,
      briefVersion:brief.version, reference:readAsset(assets, reference), logo:readAsset(assets, logo)});
    state.visuals = history;
  },
};
