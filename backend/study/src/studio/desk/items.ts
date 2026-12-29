import { glyphsFor } from './glyphs.ts';
import { isDeepStrictEqual } from 'node:util';
import {consistentWords,permitsLettering,validWords} from './pictureText.ts';
import { bannerSpec } from './bannerSpec.ts';
import { illustrations } from './scenes.ts';
import { originalFrame, supportsFit } from './framing.ts';
import { palettes } from './palette.ts';
import { activityLine, projectFacts, type Facts } from './factBindings.ts';
import { randomUUID } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import { defaultSizeIndex, MATERIAL_BY_ID } from '../materials.ts';
import type { DeskCommands, DeskContext, DeskAsset } from './types.ts';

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
  facts?: Facts;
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
  badgeRole?: '学生' | '教师' | '工作人员';
  sizeIndex: number;
  quantity: number;
  perStudent?: boolean;
  /** 只在试排时出现。0 表示尚无印量，不能写入项目。 */
  quantityPending?: true;
  /** 起稿采用的已确认方向，后续编辑不改写来源。 */
  visualVersion?: number;
  /** 旧件与角色胸牌把项目名称排在活动行，其余起稿件用独立标题。 */
  nameInTitle?: true;
  name: string;
  status: 'pending' | 'editing' | 'review' | 'locked';
  versions: DesignVersion[];
  removedAt: number | null;
}
// 早期胸牌只有显示名。新稿与副本均保留角色，业务规则不依赖改名。
export function badgeRole(item:DeskItem):DeskItem['badgeRole'] {
  if (item.materialId!=='badge') return;
  if (item.badgeRole) return item.badgeRole;
  if (item.name==='胸牌母版' || item.name==='学生胸牌母版') return '学生';
  if (item.name==='教师胸牌母版') return '教师';
  if (item.name==='工作人员胸牌母版') return '工作人员';
}
export const itemSize = (item: DeskItem) => MATERIAL_BY_ID.get(item.materialId)!.sizes[item.sizeIndex]!;
export const current = (item: DeskItem) => item.versions.at(-1)!;

export function items(state: DeskContext['state']) {
  return (state.items ?? []) as DeskItem[];
}

export function getItem(ctx: DeskContext, itemId: unknown, version: unknown) {
  const item = items(ctx.state).find(i => i.id === itemId && !i.removedAt);
  if (!item) throw new HttpError(409, 'item_unavailable', '此件已移除或不属于当前项目');
  if (version !== current(item).version) throw new HttpError(409, 'version_conflict', '此件已有新版本，请核对修改');
  return item;
}

export function sourceCurrent(ctx:DeskContext,item:DeskItem) {
  return !item.rowId || ctx.sheetRows.some(r=>r.id===item.rowId && r.materialId===item.materialId &&
    r.quantity===item.quantity);
}

export function assertEditable(item: DeskItem) {
  if (item.removedAt || (item.status !== 'pending' && item.status !== 'editing')) {
    throw new HttpError(409, 'item_readonly', '此件暂不可修改，请核对审稿和定稿状态');
  }
}

export function visible(assets: DeskAsset[], design: Design) {
  return [design.background, design.logo].every(ref => !ref ||
    assets.some(a => a.id === ref.id && a.ownerId === ref.ownerId && a.version === ref.version));
}

export function assertAssets(ctx: DeskContext, design: Design) {
  if (!visible(ctx.assets, design)) {
    throw new HttpError(409, 'asset_unavailable', '素材已变更或失去使用权限，请重新核对');
  }
}

// 仅处理响应快照。不能把脱敏结果写回原历史。
export function redactItems(state: DeskContext['state'], assets: DeskAsset[]) {
  for (const item of items(state)) {
    item.versions = item.versions.map(v => visible(assets, v.design) ? v : {
      version: v.version, authorId: v.authorId, createdAt: v.createdAt, blocked: true,
      design: {title: '', background: null},
    });
  }
}

function invalidDesign(): never {
  throw new HttpError(400, 'invalid_design', '请核对模板、文字、图片及各层位置');
}

function readRef(ref: AssetRef | null | undefined) {
  if (ref === null) return null;
  if (!ref || typeof ref !== 'object') invalidDesign();
  return {id: ref.id, version: ref.version, ownerId: ref.ownerId};
}

function readStyle(layer: ElementLayer, style: LayerStyle): LayerStyle {
  const {x, y, size, align, color, font} = style;
  if (![x,y,size].every(Number.isFinite) || x < 0 || x > 100 || y < 0 || y > 100 ||
      size < 12 || size > (layer === 'logo' ? 500 : 200) ||
      !['left','center','right'].includes(align) || !['serif','sans'].includes(font) ||
      typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) invalidDesign();
  return {x, y, size, align, color, font};
}

export const designTextLimit = 200;

export function readDesign(ctx: DeskContext, input: unknown): Design {
  const data = input as Partial<Design> | null;
  if (typeof data?.title !== 'string' || data.title.length > designTextLimit) invalidDesign();
  const design: Design = {title:data.title, background:readRef(data.background)};
  if (data.fit!==undefined) {
    if (!['safe','cover','inset'].includes(data.fit)) invalidDesign();
    if (design.background) design.fit=data.fit;
  }
  if (data.logo !== undefined) design.logo = readRef(data.logo);
  for (const key of ['date', 'activity', 'subtitle', 'body'] as const) {
    const value = data[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > designTextLimit) invalidDesign();
    design[key] = value;
  }
  if (data.coast!==undefined) {
    // 配色主题与无插画标记互斥：sceneless 会撤下主题画，两者同现的输入没有一致的含义。
    if (![0,1,2].includes(data.coast) || data.template!=='ridge' || data.sceneless===true) invalidDesign();
    design.coast=data.coast;
  }
  if (data.sceneless!==undefined) {
    if (data.sceneless!==true) invalidDesign();
    design.sceneless=true;
  }
  if (data.illustration!==undefined) {
    if (!illustrations.includes(data.illustration) || design.coast!==undefined || design.sceneless) invalidDesign();
    design.illustration=data.illustration;
  }
  if (data.template !== undefined) {
    if (!['ridge','orbit','folio'].includes(data.template)) invalidDesign();
    design.template = data.template;
  }
  if (data.palette !== undefined) {
    if (!Array.isArray(data.palette) || data.palette.length!==3 ||
      data.palette.some(c=>typeof c!=='string' || !/^#[0-9a-f]{6}$/i.test(c))) invalidDesign();
    design.palette=[...data.palette];
  }
  if (data.styles !== undefined) {
    if (!data.styles || typeof data.styles !== 'object' || Array.isArray(data.styles)) invalidDesign();
    design.styles = {};
    for (const layer of ['title','subtitle','body','activity','date','logo'] as const) {
      const style = data.styles[layer];
      if (style === undefined) continue;
      if (!style || typeof style !== 'object') invalidDesign();
      design.styles[layer] = readStyle(layer, style);
    }
  }
  if(data.pictureText!==undefined){
    if(!validWords(data.pictureText))invalidDesign();
    design.pictureText=data.pictureText;
    delete design.fit;
    if(!consistentWords(design))invalidDesign();
  }
  assertAssets(ctx, design);
  return design;
}

export function appendVersion(ctx: DeskContext, item: DeskItem, design: Design) {
  assertEditable(item);
  if (item.fixedFonts) glyphsFor([{item,design}]);
  // 复制会新建空白件。按授权素材三元组追溯整个项目的原稿，换图后再选回也不能改写像素中的原文。
  const ref = design.background;
  const changedWords = ref && items(ctx.state).some(row => row.versions.some(({design: prior}) => {
    const old = prior.background;
    return old?.id === ref.id && old.ownerId === ref.ownerId && old.version === ref.version &&
      !isDeepStrictEqual(prior.pictureText, design.pictureText);
  }));
  if (changedWords || (design.pictureText && (!permitsLettering(item.materialId) || !consistentWords(design))))
    throw new HttpError(409,'image_words_fixed','图内文字需通过改图修改，也可更换无字底图后重新排版');
  assertAssets(ctx, current(item).design);
  assertAssets(ctx, design);
  const latest = projectFacts(ctx.brief);
  const facts = {...(current(item).facts ?? latest)};
  // 人工对齐简报的层也更新基准，其余层仍与原值比较，防止普通保存抹去待复核标记。
  if (item.nameInTitle) {
    if (design.activity===latest.school) facts.school=latest.school;
    if (design.title===latest.name) facts.name=latest.name;
  } else if (design.activity===activityLine(latest)) {
    facts.school=latest.school;
    facts.name=latest.name;
  }
  if (design.date===latest.activityDate) facts.activityDate=latest.activityDate;
  if (design.fit && (!supportsFit(item.materialId) || (design.fit==='inset' && item.materialId!=='banner'))) invalidDesign();
  const frame=originalFrame(item,design) ?? ctx.measured;
  if (design.fit && design.fit!=='cover' && item.materialId!=='badge' && !frame)
    throw new HttpError(409,'frame_unavailable','无法测量底图，请重新选择或改用居中铺满');
  const next = {...(frame ? {frame}:{}),facts,quantity:item.quantity,version: current(item).version + 1, authorId: ctx.access.actorId, createdAt: ctx.now, design};
  item.versions.push(next);
  item.status = 'editing';
  ctx.state.recentId = item.id;
  return next;
}

// 副本使用独立编号，不继承原清单行、审批或定稿。旧库按人印制的胸牌从原版人数回填。
export function copyVersion(ctx:DeskContext,item:DeskItem,source:DesignVersion,design:Design,sizeIndex:unknown=item.sizeIndex) {
  itemCommands.createItem!(ctx,{materialId:item.materialId,sizeIndex});
  const copy=items(ctx.state).at(-1)!;
  const count=Number(source.facts?.headcount);
  copy.name=item.name;
  copy.fixedFonts=item.fixedFonts;
  copy.badgeRole=badgeRole(item);
  copy.plainBadge=item.plainBadge;
  copy.quantity=source.quantity ?? (item.perStudent && Number.isSafeInteger(count) && count>0 ? count : item.quantity);
  copy.perStudent=item.perStudent;
  copy.nameInTitle=item.nameInTitle;
  copy.visualVersion=item.visualVersion;
  current(copy).quantity=copy.quantity;
  if (source.facts) current(copy).facts=source.facts;
  appendVersion({...ctx,measured:originalFrame(item,design) ?? ctx.measured},copy,design);
  return copy;
}

export const itemCommands: DeskCommands = {
  createItem(ctx, { materialId = 'poster', sizeIndex, rowId, quantity: requested, purpose }) {
    const material = typeof materialId === 'string' && ['poster','banner','badge','handbook','certificate'].includes(materialId)
      && MATERIAL_BY_ID.get(materialId);
    if (material && sizeIndex === undefined) sizeIndex = defaultSizeIndex(material);
    if (!material || typeof sizeIndex !== 'number' || !Number.isInteger(sizeIndex) || !material.sizes[sizeIndex] ||
        (materialId==='handbook' && sizeIndex!==defaultSizeIndex(material)) ||
        (materialId==='banner' && !bannerSpec(sizeIndex))) {
      throw new HttpError(400, 'invalid_item', '请选择适用的物料和规格');
    }
    let name = materialId === 'badge' ? '胸牌母版' : materialId === 'handbook' ? '手册封面' : material.name;
    let title = '';
    let role:DeskItem['badgeRole']=materialId==='badge'?'学生':undefined;
    if (purpose !== undefined) {
      if (materialId==='badge' && (purpose==='学生' || purpose==='教师' || purpose==='工作人员')) {
        role = purpose;
        title = purpose;
        name = purpose + name;
      } else if ((materialId==='poster' && (purpose==='活动海报' || purpose==='招生海报')) ||
                 (materialId==='banner' && purpose==='欢迎条幅')) {
        name = purpose;
      } else throw new HttpError(400, 'invalid_purpose', '请选择支持的用途或胸牌角色');
    }
    const all = items(ctx.state);
    // 仅引用获准项目中的原行。独立新增与移除均不改写旧工作台清单或任务。
    const row = ctx.sheetRows.find(r => r.id === rowId && r.materialId === material.id);
    if (rowId != null && !row) throw new HttpError(400, 'invalid_row', '请核对来源清单');
    if (row && all.some(i => i.rowId === row.id && !i.removedAt)) {
      throw new HttpError(409, 'duplicate_row', '此行已有设计，请打开原稿');
    }
    const facts = projectFacts(ctx.brief);
    if (requested !== undefined && (typeof requested !== 'number' || !Number.isInteger(requested) ||
        requested < 1 || requested > 100000 || (row && requested !== row.quantity))) {
      throw new HttpError(400, 'invalid_quantity', '请核对印刷份数，须为 1 至 100000 的整数且与来源清单一致');
    }
    const perStudent = requested === undefined && !row && materialId==='badge' &&
      role==='学生' && ctx.brief.fields.headcount.confirmed &&
      Number.isSafeInteger(Number(facts.headcount)) && Number(facts.headcount)>0;
    const activity=activityLine(facts);
    // 新建的稿不再自动带出模板场景画（ADR 0014）：插画位是配色排版底，要画面走配色主题或底图。
    const design:Design = {title,background:null,sceneless:true,activity:activity.length<=200 ? activity : '',
      date:facts.activityDate.length<=200 ? facts.activityDate : ''};
    const quantity=row?.quantity ?? requested ?? (perStudent ? Number(facts.headcount) : 1);
    all.push({
      id: randomUUID(), number: all.length + 1,
      name, materialId: material.id, sizeIndex, badgeRole:role, plainBadge:role && true,
      rowId: row?.id ?? null, perStudent, quantity, status: 'pending', removedAt: null,
      versions: [{version: 0, quantity, authorId: ctx.access.actorId, createdAt: ctx.now, design, facts}],
    });
    ctx.state.items = all;
  },
  removeItem(ctx, { itemId, version }) {
    const item = getItem(ctx, itemId, version);
    assertEditable(item);
    assertAssets(ctx, current(item).design);
    item.removedAt = ctx.now;
    if (ctx.state.recentId === item.id) {
      const remaining = items(ctx.state).filter(i => !i.removedAt && current(i).version > 0);
      ctx.state.recentId = remaining.sort((a,b) => current(b).createdAt - current(a).createdAt)[0]?.id ?? null;
    }
  },
  saveDraft(ctx, { itemId, version, design, expectedActorId }) {
    if (expectedActorId !== undefined && expectedActorId !== ctx.access.actorId) {
      throw new HttpError(403, 'actor_changed', '登录账号已变更');
    }
    const item=getItem(ctx,itemId,version);
    const draft=readDesign(ctx,design);
    const old=current(item).design.background;
    if (!draft.pictureText && !draft.fit && draft.background && supportsFit(item.materialId) &&
      (old?.id!==draft.background.id || old.version!==draft.background.version || old.ownerId!==draft.background.ownerId)) {
      draft.fit='safe';
    }
    if (!draft.palette && draft.template && draft.template!==current(item).design.template) {
      draft.palette=palettes[draft.template];
    }
    appendVersion(ctx,item,draft);
  },
};
