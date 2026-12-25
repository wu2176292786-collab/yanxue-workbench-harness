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
