import type { DeskDoc } from './api.ts'
import type { AssetRef } from './items.ts'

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
