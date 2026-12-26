import type { DeskDoc } from './api.ts'
import { MATERIAL_BY_ID, sizeLabel } from '../studio/materials.ts'

type DeskAsset = DeskDoc['assets'][number]
export type AssetRef = Pick<DeskAsset, 'id' | 'version' | 'ownerId'>;
export type ElementLayer = 'title' | 'subtitle' | 'body' | 'activity' | 'date' | 'logo';
export interface LayerStyle {
  x: number;
  y: number;
  size: number;
  align: 'left' | 'center' | 'right';
  color: string;
  font: 'sans' | 'serif';
}
export interface Design {
  pictureText?: import('./pictureText.ts').PictureText;
  coast?: 0|1|2;
  /** ADR 0014：动态方向只继承排版几何。为 true 且没有底图时不画模板配套的场景插画。 */
  sceneless?: true;
  /** 按场景类型组合的插图，随方向配色上色。与 coast、sceneless 互斥，换底图后不绘制。 */
  illustration?: import('./scenes.ts').Illustration;
  fit?: import('./framing.ts').Fit;
  palette?: [string,string,string];
  subtitle?: string;
  body?: string;
  activity?: string;
  date?: string;
  logo?: AssetRef | null;
  template?: 'ridge' | 'orbit' | 'folio';
  styles?: Partial<Record<ElementLayer, LayerStyle>>;
  title: string;
  background: AssetRef | null;
}
export interface DesignVersion {
  frame?: import('./framing.ts').Frame;
  quantity?: number;
  version: number;
  authorId: string;
  createdAt: number;
  design: Design;
  blocked?: boolean;
}
export interface DeskItem {
  /** 新件的胸牌不印制作术语。 */
  plainBadge?:true;
  fixedFonts?:true;
  id: string;
  number: number;
  rowId: string | null;
  materialId: string;
  sizeIndex: number;
  quantity: number;
  perStudent?:boolean;
  nameInTitle?:true;
  quantityPending?:true;
  visualVersion?:number;
  name: string;
  status: 'pending' | 'editing' | 'review' | 'locked';
  versions: DesignVersion[];
  removedAt: number | null;
}
export const current = (item: DeskItem) => item.versions.at(-1)!;

export const statuses = {pending: '待设计', editing: '编辑中', review: '待审稿', locked: '已定稿'}
export const itemLabel = (item: DeskItem) => '#' + String(item.number).padStart(3, '0') + ' ' + item.name
export const editable = (item: DeskItem) =>
  !item.removedAt && !current(item).blocked && (item.status === 'pending' || item.status === 'editing')

export function items(doc: DeskDoc) {
  return ((doc.state.items ?? []) as DeskItem[]).filter(item => !item.removedAt)
}
export function recent(doc: DeskDoc) {
  const saved = items(doc).filter(i => editable(i) && current(i).version > 0)
  return saved.find(i => i.id === doc.state.recentId) ??
    saved.sort((a,b) => current(b).createdAt - current(a).createdAt)[0]
}
export function findAsset(doc: DeskDoc, ref: AssetRef | null) {
  return ref && doc.assets.find(a => a.id === ref.id && a.version === ref.version && a.ownerId === ref.ownerId)
}
export function designAvailable(doc: DeskDoc, design: Design) {
  return [design.background, design.logo].every(ref => !ref || !!findAsset(doc, ref))
}
export const itemSize = (item: DeskItem) => MATERIAL_BY_ID.get(item.materialId)!.sizes[item.sizeIndex]!
export const dimensions = (item: DeskItem) => sizeLabel(itemSize(item))

export function needsDeliveryReview(doc:DeskDoc,item:DeskItem) {
  return !!doc.factChanges?.[item.id]?.length || (item.status==='locked' && !doc.effectiveFinalIds?.includes(item.id))
}

// Changing identity, a saved version or any selected asset invalidates local review.
export function deliveryKey(doc:DeskDoc,item:DeskItem) {
  const {actorId,role,canWrite}=doc.access
  const {version,design,blocked}=current(item)
  const ref=(value?:AssetRef|null)=>value && [value.id,value.version,value.ownerId,!!findAsset(doc,value)]
  return JSON.stringify([doc.projectId,doc.revision,actorId,role,canWrite,item.id,version,item.status,
    item.quantity,item.sizeIndex,blocked,needsDeliveryReview(doc,item),ref(design.background),ref(design.logo)])
}
