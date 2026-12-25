import type { DeskDoc } from './api.ts'
import type { AssetRef } from './items.ts'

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

export interface VisualVersion extends Direction {
  version: number;
  authorId: string;
  createdAt: number;
  briefVersion: string;
  reference: AssetRef | null;
  logo: AssetRef | null;
  blocked?: boolean;
}

export const visuals = (doc: DeskDoc) => (doc.state.visuals ?? []) as VisualVersion[]

// 同一个模板可有多代插图和色板。旧版缺少场景时，不能用模板名推断新方向已获确认。
export function sameDirection(a:Direction,b:Direction) {
  return a.scene===b.scene && a.template===b.template && a.font===b.font &&
    a.name===b.name && a.title===b.title && a.subtitle===b.subtitle &&
    a.palette.every((color,index)=>color===b.palette[index])
}

export function isConfirmedDirection(direction:Direction,visual?:VisualVersion) {
  return visual && !visual.blocked && sameDirection(direction,visual) &&
    (!('version' in direction) || direction.version===visual.version)
}
