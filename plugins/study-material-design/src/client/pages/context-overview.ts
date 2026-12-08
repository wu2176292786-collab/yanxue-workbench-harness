/**
 * 项目空间「企业业务上下文」三张卡片的数据与文案（纯函数，便于单测）。
 * 契约：docs/context-hub/CONTRACT.md §2.5 GET /api/context/overview。
 * 只显示接口真实返回的数字；读不到时给出状态说明，绝不补假数字。
 */
import type { ContextAction, ContextTab } from '../nav.ts';

export interface ContextOverview {
  suppliers: { count: number; updatedAt: number | null; expiredQuotes: number; missingPrices: number };
  references: { count: number; indexed: number; updatedAt: number | null };
  profile: { revision: number; filledFields: number; totalFields: number; updatedAt: number | null };
}

export type CardTone = 'ok' | 'warn' | 'muted';

export interface ContextCardModel {
  tab: ContextTab;
  title: string;
  scope: string;
  /** 主数字，null = 没有可显示的真实数字 */
  figure: string | null;
  figureUnit: string;
  /** 状态行：最近更新 / 提醒 / 读取失败说明 */
  lines: { text: string; tone: CardTone }[];
  primary: { label: string; tab: ContextTab };
  secondary: { label: string; tab: ContextTab; action: ContextAction } | null;
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

export function relativeTime(ts: number, now = Date.now()): string {
  const d = Math.max(0, now - ts);
  if (d < 60_000) return '刚刚';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`;
  if (d < 7 * 86_400_000) return `${Math.floor(d / 86_400_000)} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
}

const updatedLine = (ts: number | null | undefined, now: number, emptyText: string) =>
  typeof ts === 'number' && ts > 0 ? { text: `最近更新 ${relativeTime(ts, now)}`, tone: 'muted' as const } : { text: emptyText, tone: 'muted' as const };

/** 读取状态：loading 读取中 / error 读不到（带人话原因）/ ready 有数据。 */
export type OverviewState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: ContextOverview };

export function contextCards(state: OverviewState, now = Date.now()): ContextCardModel[] {
  const base: Omit<ContextCardModel, 'figure' | 'figureUnit' | 'lines'>[] = [
    { tab: 'suppliers', title: '供应商资源库', scope: '基地 / 交通 / 餐饮 / 住宿…', primary: { label: '管理供应商', tab: 'suppliers' }, secondary: { label: '导入供应商库', tab: 'suppliers', action: 'import-suppliers' } },
    { tab: 'references', title: '研学方案参考库', scope: '历史方案 / 课程 / 手册', primary: { label: '管理参考方案', tab: 'references' }, secondary: { label: '导入研学方案', tab: 'references', action: 'upload-reference' } },
    { tab: 'profile', title: '企业经营档案', scope: '资质 / 品牌 / 服务规范', primary: { label: '完善企业资料', tab: 'profile' }, secondary: null },
  ];
  if (state.kind !== 'ready') {
    const line = state.kind === 'loading'
      ? { text: '正在读取…', tone: 'muted' as const }
      : { text: state.message, tone: 'warn' as const };
    return base.map((card) => ({ ...card, figure: null, figureUnit: '', lines: [line] }));
  }
  const { suppliers: s, references: r, profile: p } = state.data;
  const supplierLines: ContextCardModel['lines'] = [];
  if (isCount(s?.count)) {
    supplierLines.push(updatedLine(s.updatedAt, now, s.count ? '更新时间未记录' : '还没有登记供应商'));
    if (isCount(s.expiredQuotes) && s.expiredQuotes > 0) supplierLines.push({ text: `${s.expiredQuotes} 条报价已过期`, tone: 'warn' });
    if (isCount(s.missingPrices) && s.missingPrices > 0) supplierLines.push({ text: `${s.missingPrices} 项还没有价格（待询价）`, tone: 'warn' });
    if (s.count > 0 && !s.expiredQuotes && !s.missingPrices) supplierLines.push({ text: '报价都在有效期内', tone: 'ok' });
  } else supplierLines.push({ text: '暂时读不到供应商数量', tone: 'warn' });

  const referenceLines: ContextCardModel['lines'] = [];
  if (isCount(r?.count)) {
    referenceLines.push(updatedLine(r.updatedAt, now, r.count ? '更新时间未记录' : '还没有上传方案'));
    if (r.count > 0 && isCount(r.indexed)) {
      referenceLines.push(r.indexed < r.count
        ? { text: `${r.indexed} 份可搜索，${r.count - r.indexed} 份仅存档`, tone: 'muted' }
        : { text: '全部可以搜索', tone: 'ok' });
    }
  } else referenceLines.push({ text: '暂时读不到方案数量', tone: 'warn' });

  const profileLines: ContextCardModel['lines'] = [];
  let profileFigure: string | null = null;
  const total = isCount(p?.totalFields) ? p.totalFields : 0;
  if (total > 0 && isCount(p.filledFields)) {
    const filled = Math.min(p.filledFields, total);
    profileFigure = `${filled}/${total}`;
    profileLines.push(updatedLine(p.updatedAt, now, filled ? '更新时间未记录' : '还没有填写'));
    profileLines.push(filled >= total ? { text: '资料已填全', tone: 'ok' } : { text: `还有 ${total - filled} 项没填`, tone: filled ? 'muted' : 'warn' });
  } else profileLines.push({ text: '暂时读不到档案完整度', tone: 'warn' });

  return [
    { ...base[0]!, figure: isCount(s?.count) ? String(s.count) : null, figureUnit: '家', lines: supplierLines },
    { ...base[1]!, figure: isCount(r?.count) ? String(r.count) : null, figureUnit: '份', lines: referenceLines },
    { ...base[2]!, figure: profileFigure, figureUnit: '项', lines: profileLines },
  ];
}

/** 接口错误 → 给运营人员看的话。 */
export function overviewErrorText(status: number | null): string {
  if (status === 404) return '企业资料服务还没有开通';
  if (status === 502 || status === 503) return '企业资料服务暂时连不上，稍后再试';
  if (status === 401 || status === 403) return '登录状态失效，刷新页面后再试';
  if (status === null) return '网络连接中断，暂时读不到';
  return '暂时读不到企业资料，稍后再试';
}
