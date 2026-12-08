/**
 * 项目空间 ·「企业业务上下文」区块（契约原稿 §2.1 线框）。
 * - 只有装了 dsh-study-context-hub 才显示；没装时整个区块不出现（企业空间仍是原来的预览页）。
 * - 数字全部来自 GET /study/api/context/overview；读不到时只显示状态说明，不显示假数字。
 * - 点击：把要打开的模块写进 sessionStorage 'yx:context-tab'，再切到企业空间页面。
 */
import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Building2, Plus, RefreshCw, Truck } from 'lucide-react';
import { api } from '../ui.tsx';
import { ApiError, request } from './api.ts';
import { CONTEXT_HUB_PAGE, CONTEXT_HUB_PLUGIN, CONTEXT_TAB_KEY, CONTEXT_ACTION_KEY, type ContextTab, type ContextAction } from '../nav.ts';
import { contextCards, overviewErrorText, type ContextOverview, type OverviewState } from './context-overview.ts';

const ICON: Record<ContextTab, typeof Truck> = { suppliers: Truck, references: BookOpen, profile: Building2 };

/** 读一次已安装插件列表（和左侧导航同一个接口）。null = 还在读。 */
function useContextHubInstalled(): boolean | null {
  const [installed, setInstalled] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ plugins: { name: string }[] }>('plugins').then(
      (r) => { if (alive) setInstalled(r.plugins.some((p) => p.name === CONTEXT_HUB_PLUGIN)); },
      () => { if (alive) setInstalled(false); }, // 读不到插件列表时按未安装处理，不露出可能打不开的入口
    );
    return () => { alive = false; };
  }, []);
  return installed;
}

export function ContextHubCards({ select }: { select?: (id: string | null) => void }) {
  const installed = useContextHubInstalled();
  const [state, setState] = useState<OverviewState>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const data = await request<ContextOverview>('/api/context/overview');
      setState({ kind: 'ready', data });
    } catch (err) {
      setState({ kind: 'error', message: overviewErrorText(err instanceof ApiError ? err.status : null) });
    }
  }, []);

  useEffect(() => {
    if (installed) void load();
  }, [installed, load]);

  if (!installed || !select) return null;

  const open = (tab: ContextTab, action?: ContextAction) => {
    try {
      sessionStorage.setItem(CONTEXT_TAB_KEY, tab);
      if (action) sessionStorage.setItem(CONTEXT_ACTION_KEY, action); else sessionStorage.removeItem(CONTEXT_ACTION_KEY);
    } catch { /* 隐私模式下写不进去时仍然进入企业空间首页 */ }
    select(CONTEXT_HUB_PAGE);
  };

  return (
    <section className="pj-ctx" aria-labelledby="pj-ctx-title">
      <div className="pj-ctx-head">
        <h2 id="pj-ctx-title">企业业务上下文</h2>
        <span>供应商、历史方案和企业资料在企业空间统一管理，策划时直接引用</span>
        {state.kind === 'error' && (
          <button type="button" className="pj-ctx-retry" onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden />
            重新读取
          </button>
        )}
      </div>
      <div className="pj-ctx-grid">
        {contextCards(state).map((card) => {
          const Icon = ICON[card.tab];
          return (
            <article key={card.tab} className="pj-ctx-card" aria-busy={state.kind === 'loading' || undefined}>
              <button type="button" className="pj-ctx-main" onClick={() => open(card.primary.tab)} aria-label={`${card.title}：${card.primary.label}`}>
                <span className="pj-ctx-ic" aria-hidden><Icon size={17} /></span>
                <span className="pj-ctx-text">
                  <b>{card.title}</b>
                  <small>{card.scope}</small>
                </span>
                {card.figure !== null && (
                  <span className="pj-ctx-fig">
                    <strong>{card.figure}</strong>
                    <em>{card.figureUnit}</em>
                  </span>
                )}
              </button>
              <ul className="pj-ctx-lines">
                {card.lines.map((line) => (
                  <li key={line.text} className={line.tone}>{line.text}</li>
                ))}
              </ul>
              <div className="pj-ctx-actions">
                <button type="button" className="pj-ctx-btn" onClick={() => open(card.primary.tab)}>{card.primary.label}</button>
                {card.secondary && (
                  <button type="button" className="pj-ctx-btn ghost" onClick={() => open(card.secondary!.tab, card.secondary!.action)}>
                    <Plus size={13} aria-hidden />
                    {card.secondary.label}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
