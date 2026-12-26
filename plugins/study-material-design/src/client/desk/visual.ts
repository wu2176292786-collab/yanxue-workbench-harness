import type { DeskDoc } from './api.ts'
import type { AssetRef } from './items.ts'

export interface Direction {
  scene?: 'river' | 'lights' | 'nature';
  /** 动态方向只继承排版几何，插画位是纯排版预览，不带场景画（ADR 0001）。 */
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
