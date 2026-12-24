import { HttpError } from '../../errors.ts';
import type { DeskAsset, DeskCommands, DeskContext } from './types.ts';
import type { AssetRef } from './items.ts';
import type { Brief } from './brief.ts';

export interface Direction {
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
  const where = fields.location.value || title;
  const subject = fields.courses.value.split('、')[0] || title;
  return [
    {template:'ridge', name:'听山观水', title, subtitle, font:'serif', palette:['#0b4561','#137879','#d9f2e6'],
      composition:'左上留白', motif:'山水与飞鸟', hierarchy:'大宋体题名',
      reason:'以层叠山水引出「'+where+'」的探索路线，留白让活动主题从远处也清晰。'},
    {template:'orbit', name:'星夜漫游', title, subtitle, font:'sans', palette:['#fff2d0','#fcb650','#142654'],
      composition:'下方居中', motif:'星球与轨道', hierarchy:'粗黑体与小字',
      reason:'用环绕轨道表现「'+subject+'」的发现过程，适合强调观察与提问。'},
    {template:'folio', name:'古城拾影', title, subtitle, font:'serif', palette:['#fff0cd','#f3b467','#9c392b'],
      composition:'中轴对称', motif:'城门与瓦檐', hierarchy:'宋体题签与落款',
      reason:'为「'+title+'」设计一页纪念册，城门框景突出集体出行的仪式感。'},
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
  confirmVisual({state,brief,assets,access,now}, {template,briefVersion,previousVersion,reference,logo}) {
    if (access.role !== 'owner' && access.role !== 'admin') {
      throw new HttpError(403, 'visual_owner_only', '请由项目负责人确认主视觉');
    }
    const history = visuals(state);
    if (briefVersion !== brief.version || previousVersion !== history.length) {
      throw new HttpError(409, 'visual_changed', '简报或主视觉已变更，请重新核对');
    }
    const direction = directions(brief).find(d => d.template === template);
    if (!direction) throw new HttpError(400, 'invalid_direction', '请选择一个主视觉方向');
    history.push({...direction, version:history.length+1, authorId:access.actorId, createdAt:now,
      briefVersion:brief.version, reference:readAsset(assets, reference), logo:readAsset(assets, logo)});
    state.visuals = history;
  },
};
