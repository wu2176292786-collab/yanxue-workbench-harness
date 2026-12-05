import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, ApiUnreachable } from './api.ts';
import {
  templatesApi,
  type TemplatePromptPackage,
  type TemplateRecord,
} from './api-templates.ts';
import { getMaterial, materialAspect, type MaterialId } from './materials.ts';
import { refsForTemplate } from './templateRefs.ts';
import { toast } from './kit.tsx';

type OriginFilter = 'all' | 'seed' | 'user';

const ORIGIN_TABS: { id: OriginFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'seed', label: '官方模板' },
  { id: 'user', label: '我的模板' },
];

function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof ApiUnreachable) return '无法连接模板服务，请确认后端已启动';
  return '加载失败，请稍后重试';
}

function originLabel(origin: TemplateRecord['origin']): string {
  return origin === 'seed' ? '官方' : '我的';
}

function materialName(id: string): string {
  return getMaterial(id as MaterialId)?.name ?? id;
}

function materialShort(id: string): string {
  return getMaterial(id as MaterialId)?.short ?? id;
}

/** Deterministic tone class so neighbouring cards don't look identical. */
function toneOf(seed: string): string {
  let sum = 0;
  for (let i = 0; i < seed.length; i++) sum = (sum + seed.charCodeAt(i)) % 97;
  return `tone-${sum % 3}`;
}

/** Fit the material's physical aspect into the thumbnail box without distortion. */
function artBox(materialId: string): { width: number; height: number } {
  const aspect = materialAspect[materialId as MaterialId];
  const [aw, ah] = aspect ?? [4, 3];
  const scale = Math.min(128 / aw, 102 / ah);
  return {
    width: Math.max(34, Math.round(aw * scale)),
    height: Math.max(22, Math.round(ah * scale)),
  };
}

/** Generated art tile used when a template has no successful preview task. */
function ArtTile({ template }: { template: TemplateRecord }) {
  const box = artBox(template.materialId);
  return (
    <span className={`tp-thumb-art ${toneOf(template.theme || template.id)}`} aria-hidden>
      <span className="tp-sheet" style={{ width: box.width, height: box.height }}>
        <i className="tp-sheet-bar" />
        <i className="tp-sheet-line" />
        <i className="tp-sheet-line short" />
      </span>
      <span className="tp-thumb-mat">{materialShort(template.materialId)}</span>
    </span>
  );
}

export function TemplatesPage({ onHandoff }: { onHandoff?: (prompt: string) => void } = {}) {
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [origin, setOrigin] = useState<OriginFilter>('all');
  const [material, setMaterial] = useState<string>('all');
  const [q, setQ] = useState('');

  const [active, setActive] = useState<TemplateRecord | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [supplement, setSupplement] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [fillError, setFillError] = useState<string | null>(null);
  const [filled, setFilled] = useState<TemplatePromptPackage | null>(null);
  const epoch = useRef(0);

  const load = useCallback(async () => {
    const ep = ++epoch.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await templatesApi.list({ limit: 100 });
      if (ep !== epoch.current) return;
      setTemplates(res.templates);
    } catch (err) {
      if (ep !== epoch.current) return;
      setLoadError(errorText(err));
    } finally {
      if (ep === epoch.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(
    () => ({
      all: templates.length,
      seed: templates.filter((t) => t.origin === 'seed').length,
      user: templates.filter((t) => t.origin === 'user').length,
    }),
    [templates],
  );

  /** Material chips in the order the server returned them (seed recipe order). */
  const materialIds = useMemo(() => {
    const seen = new Set<string>();
    for (const t of templates) if (t.materialId) seen.add(t.materialId);
    return [...seen];
  }, [templates]);

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return templates.filter((t) => {
      if (origin !== 'all' && t.origin !== origin) return false;
      if (material !== 'all' && t.materialId !== material) return false;
      if (!needle) return true;
      const mat = getMaterial(t.materialId as MaterialId);
      return [t.title, t.theme, t.style, t.compositionNotes, mat?.name ?? '', mat?.short ?? ''].some((s) =>
        s.toLowerCase().includes(needle),
      );
    });
  }, [templates, origin, material, q]);

  const openDetail = (t: TemplateRecord) => {
    setActive(t);
    setValues(Object.fromEntries(t.textSlots.map((slot) => [slot.key, slot.defaultText])));
    setSupplement('');
    setFillError(null);
  };

  const closeDetail = useCallback(() => {
    setActive(null);
    setFillError(null);
  }, []);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) closeDetail();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, submitting, closeDetail]);

  const resetFilters = () => {
    setOrigin('all');
    setMaterial('all');
    setQ('');
  };

  const submitFill = async () => {
    if (!active || submitting) return;
    setSubmitting(true);
    setFillError(null);
    try {
      const slotValues: Record<string, string> = {};
      for (const slot of active.textSlots) slotValues[slot.key] = (values[slot.key] ?? '').trim();
      const res = await templatesApi.fill(active.id, {
        textSlots: slotValues,
        ...(supplement.trim() ? { prompt: supplement.trim() } : {}),
      });
      setActive(null);
      setFilled(res.promptPackage);
      toast('提示词已展开，可以复制给 Agent 或直接开始生成。', { tone: 'success' });
    } catch (err) {
      setFillError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="tp-page">
      <header className="tp-head">
        <div className="tp-head-copy">
          <h1>模板中心</h1>
          <p>每个模板都是一份生成配方：选好物料、主题与风格，填上活动文案，就能生成同调性的研学物料。</p>
        </div>
        <label className="tp-search">
          <svg viewBox="0 0 24 24" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.6-3.6" />
          </svg>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索模板、主题或风格"
            aria-label="搜索模板"
          />
          {q && (
            <button type="button" className="tp-search-clear" onClick={() => setQ('')} aria-label="清除搜索">
              ×
            </button>
          )}
        </label>
      </header>

      <div className="tp-toolbar">
        <div className="tp-tabs" role="tablist" aria-label="模板来源">
          {ORIGIN_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={origin === tab.id}
              className={`tp-tab${origin === tab.id ? ' on' : ''}`}
              onClick={() => setOrigin(tab.id)}
            >
              {tab.label}
              <span className="tp-tab-num">{counts[tab.id]}</span>
            </button>
          ))}
        </div>

        <div className="tp-chips" role="group" aria-label="按物料类型筛选">
          <button
            type="button"
            className={`tp-chip${material === 'all' ? ' on' : ''}`}
            aria-pressed={material === 'all'}
            onClick={() => setMaterial('all')}
          >
            全部物料
          </button>
          {materialIds.map((id) => (
            <button
              key={id}
              type="button"
              className={`tp-chip${material === id ? ' on' : ''}`}
              aria-pressed={material === id}
              onClick={() => setMaterial(id)}
            >
              {materialShort(id)}
            </button>
          ))}
        </div>
      </div>

      <p className="tp-count" aria-live="polite">
        {loading ? '正在加载模板…' : `共 ${visible.length} 个模板`}
      </p>

      {filled && <PromptPack pack={filled} onClose={() => setFilled(null)} onHandoff={onHandoff} />}

      {loading ? (
        <div className="tp-grid" aria-hidden>
          {Array.from({ length: 6 }, (_, i) => (
            <div className="tp-skeleton" key={i}>
              <i />
              <span />
              <span className="short" />
            </div>
          ))}
        </div>
      ) : loadError ? (
        <div className="tp-state">
          <b>模板加载失败</b>
          <p>{loadError}</p>
          <button type="button" className="mini-btn" onClick={() => void load()}>
            重新加载
          </button>
        </div>
      ) : visible.length ? (
        <div className="tp-grid">
          {visible.map((t) => {
            const refs = refsForTemplate(t);
            return (
            <button
              key={t.id}
              type="button"
              className="tp-card"
              onClick={() => openDetail(t)}
              aria-label={`使用模板：${t.title}（${materialName(t.materialId)} · ${t.theme} · ${t.style}）`}
            >
              <span className="tp-thumb">
                <span className={`tp-art ${refs.length ? '' : toneOf(t.theme || t.id)}`}>
                  {refs.length ? (
                    <img
                      className="tp-art-img"
                      src={refs[0].src}
                      alt={`${materialName(t.materialId)} 设计参考`}
                      loading="lazy"
                    />
                  ) : (
                    <ArtTile template={t} />
                  )}
                </span>
                <span className={`tp-origin ${t.origin}`}>{originLabel(t.origin)}</span>
                {refs.length > 0 && <span className="tp-ref-badge">灵感参考</span>}
              </span>
              <span className="tp-card-body">
                <span className="tp-card-title">{t.title}</span>
                <span className="tp-tags">
                  <span className="tp-tag mat">{materialShort(t.materialId)}</span>
                  {t.theme && <span className="tp-tag">{t.theme}</span>}
                  {t.style && <span className="tp-tag style">{t.style}</span>}
                </span>
                <span className="tp-card-foot">
                  <span>{t.textSlots.length ? `${t.textSlots.length} 个文案槽位` : '无需填文案'}</span>
                  <span className="tp-use">使用模板 →</span>
                </span>
              </span>
            </button>
            );
          })}
        </div>
      ) : (
        <div className="tp-state">
          <b>没有匹配的模板</b>
          <p>换个物料类型或关键词试试，也可以清空筛选查看全部模板。</p>
          <button type="button" className="mini-btn" onClick={resetFilters}>
            清除筛选
          </button>
        </div>
      )}

      {active && (
        <div
          className="tp-modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !submitting) closeDetail();
          }}
        >
          <div className="tp-modal" role="dialog" aria-modal="true" aria-labelledby="tp-modal-title">
            <header className="tp-modal-head">
              <div>
                <span className="tp-modal-kicker">
                  {originLabel(active.origin)}模板 · {materialName(active.materialId)}
                </span>
                <h2 id="tp-modal-title">{active.title}</h2>
              </div>
              <button
                type="button"
                className="tp-close"
                onClick={closeDetail}
                disabled={submitting}
                aria-label="关闭"
              >
                ×
              </button>
            </header>

            <div className="tp-modal-tags">
              {active.theme && <span className="tp-tag">{active.theme}</span>}
              {active.style && <span className="tp-tag style">{active.style}</span>}
              <span className="tp-tag mat">{materialName(active.materialId)}</span>
            </div>

            {active.compositionNotes && (
              <div className="tp-notes">
                <b>构图约束</b>
                <p>{active.compositionNotes}</p>
              </div>
            )}

            {(() => {
              const refs = refsForTemplate(active);
              if (!refs.length) return null;
              return (
                <section className="tp-inspiration">
                  <b>
                    灵感参考 <em>真实设计原作 · 仅作参考，成品由 AI 重新生成</em>
                  </b>
                  <div className="tp-insp-grid">
                    {refs.map((ref, i) => (
                      <figure className="tp-insp-item" key={ref.src}>
                        <a
                          href={ref.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          title={ref.sourceUrl ? '查看原作' : '查看原图'}
                        >
                          <img
                            src={ref.src}
                            alt={`${materialName(active.materialId)} 灵感参考 ${i + 1}${ref.author ? `（${ref.author}）` : ''}`}
                            loading="lazy"
                          />
                        </a>
                        {(ref.author || ref.sourceName) && (
                          <figcaption>
                            {ref.author}
                            {ref.author && ref.sourceName ? ' · ' : ''}
                            {ref.sourceName}
                          </figcaption>
                        )}
                      </figure>
                    ))}
                  </div>
                </section>
              );
            })()}

            <form
              className="tp-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitFill();
              }}
            >
              <section className="tp-sec">
                <h3>填写画面文案</h3>
                {active.textSlots.length ? (
                  <div className="tp-fields">
                    {active.textSlots.map((slot) => (
                      <label className="tp-field" key={slot.key}>
                        <span className="tp-field-lb">
                          {slot.label}
                          <em>{slot.maxChars} 字内</em>
                        </span>
                        <input
                          value={values[slot.key] ?? ''}
                          maxLength={slot.maxChars}
                          placeholder={slot.defaultText || `填写${slot.label}`}
                          onChange={(e) =>
                            setValues((v) => ({ ...v, [slot.key]: e.target.value }))
                          }
                        />
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="tp-hint">此模板没有文案槽位，直接生成即可。</p>
                )}
              </section>

              <section className="tp-sec">
                <h3>
                  补充要求 <em>可选</em>
                </h3>
                <textarea
                  className="tp-textarea"
                  rows={3}
                  maxLength={500}
                  value={supplement}
                  placeholder="例如：画面保持清爽，上方留出天空；把主标题放在左侧。"
                  onChange={(e) => setSupplement(e.target.value)}
                />
                <span className="tp-counter">{supplement.length} / 500</span>
              </section>

              <p className="tp-cost">下一步只整理画面和提示词，不生成、不扣积分；看到画面说明后，你再决定是否交给 Agent 生成（生成前会确认费用）。</p>
              {fillError && <p className="tp-error">{fillError}</p>}

              <footer className="tp-modal-foot">
                <button type="button" className="mini-btn" onClick={closeDetail} disabled={submitting}>
                  取消
                </button>
                <button type="submit" className="mini-btn wb-primary" disabled={submitting}>
                  {submitting ? '正在整理画面…' : '下一步：确认画面'}
                </button>
              </footer>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}


/**
 * Turn the prompt package into a message the Agent can act on.
 * The raw prompt alone leaves out the material and the print geometry, which
 * the Agent needs to pass the right aspect_ratio to generate_image.
 */
function agentPromptOf(pack: TemplatePromptPackage): string {
  return [
    `请用下面的提示词生成一张「${pack.material.name}」设计图，生成完成后把图片展示给我。`,
    '',
    `画幅：${pack.imageGenArgs.aspect_ratio}；实际印刷尺寸：${pack.printSizeMm.width} × ${pack.printSizeMm.height} mm。`,
    '',
    '提示词：',
    pack.prompt,
  ].join('\n');
}

/** fill 之后的提示词结果：可复制、可带回对话交给 Agent 生成。 */
function PromptPack({ pack, onClose, onHandoff }: { pack: TemplatePromptPackage; onClose: () => void; onHandoff?: (prompt: string) => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pack.prompt);
      setCopied(true);
      toast('提示词已复制', { tone: 'success' });
    } catch {
      toast('复制失败，请手动选择文本复制', { tone: 'error' });
    }
  };
  /** 交给对话：写进输入框（用户可编辑后发送）；没有注入通道时退回复制。 */
  const handoff = () => {
    if (onHandoff) {
      onHandoff(agentPromptOf(pack));
      return;
    }
    void navigator.clipboard.writeText(agentPromptOf(pack)).then(
      () => toast('提示词已复制，回到对话粘贴发送即可', { tone: 'success' }),
      () => toast('复制失败，请手动选择文本复制', { tone: 'error' }),
    );
  };
  return (
    <div className="study-result-banner prompt-pack" role="status">
      <div className="prompt-pack-head">
        <b>「{pack.title}」画面已确认</b>
        <span>
          {pack.material.name} · 印刷 {pack.printSizeMm.width}×{pack.printSizeMm.height}mm · 建议画幅 {pack.aspectRatio}
        </span>
      </div>
      <p style={{ margin: '8px 0', color: '#6E6E73', fontSize: 13 }}>
        下一步交给 Agent 生成：它会先告诉你生成几张、预计花多少积分，你确认后才扣费。
      </p>
      <details>
        <summary style={{ cursor: 'pointer', color: '#6E6E73', fontSize: 13 }}>给技术同事看：完整提示词</summary>
        <pre className="prompt-pack-body">{pack.prompt}</pre>
        <div className="prompt-pack-meta">
          <span>负面词：{pack.negativePrompt}</span>
          {pack.notes.map((note) => <span key={note}>{note}</span>)}
        </div>
      </details>
      <div className="prompt-pack-actions">
        <button type="button" className="mini-btn wb-primary" onClick={handoff}>交给 Agent 生成</button>
        <button type="button" className="mini-btn" onClick={() => void copy()}>{copied ? '已复制' : '复制提示词'}</button>
        <button type="button" className="mini-btn" onClick={onClose}>关闭</button>
      </div>
    </div>
  );
}
