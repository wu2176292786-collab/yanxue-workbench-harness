/** #/study-bid/:projectId/draft — 方案生成：基于已确认的 18 项关键信息确定性生成结构化方案初稿，在线预览并下载 Markdown。 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { bidApi, bidErrorHint, formatTime, BidApiError, BidAuthError } from '../api.ts';
import { BidStepNav } from '../components/BidStepNav.tsx';
import {
  BID_ITEM_LABELS,
  BID_ROLE_LABELS,
  type BidDraftView,
  type BidFile,
  type BidProject,
} from '../types.ts';

interface DraftPageError {
  text: string;
  /** 错误码，用于在 409 bid_analysis_incomplete 时补充「前往解析确认」入口。 */
  code: string;
}

/** GET drafts/latest 在尚未生成时返回 404 bid_draft_not_found：这是空状态，不是错误。 */
function isDraftNotFound(err: unknown): boolean {
  return err instanceof BidApiError && (err.code === 'bid_draft_not_found' || err.status === 404);
}

function sourceLabels(ids: string[]): string[] {
  return ids.map((id) => BID_ITEM_LABELS[id] ?? id);
}

function signatureExcerpt(signature: string): string {
  return signature.length > 12 ? `${signature.slice(0, 12)}…` : signature || '—';
}

const BTN_IDLE_LABEL = '生成方案初稿';
const BTN_REGEN_LABEL = '重新生成';

export function BidDraftPage({ projectId, onAuthRequired }: { projectId: string; onAuthRequired: () => void }) {
  const [project, setProject] = useState<BidProject | null>(null);
  const [files, setFiles] = useState<BidFile[]>([]);
  const [fileId, setFileId] = useState<string | null>(null);
  const [draft, setDraft] = useState<BidDraftView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<DraftPageError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  const handleErr = useCallback((err: unknown): DraftPageError => {
    if (err instanceof BidAuthError) onAuthRequired();
    return { text: bidErrorHint(err), code: err instanceof BidApiError ? err.code : '' };
  }, [onAuthRequired]);

  // ---- 初始加载：项目详情与最新初稿并行获取；初稿 404 视为尚未生成 ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      const detailReq = bidApi.projects.get(projectId).then(
        (detail) => ({ ok: true as const, detail }),
        (err: unknown) => ({ ok: false as const, err }),
      );
      const draftReq = bidApi.drafts.latest(projectId).then(
        (res) => ({ ok: true as const, draft: res.draft as BidDraftView | null }),
        (err: unknown) => (isDraftNotFound(err) ? { ok: true as const, draft: null } : { ok: false as const, err }),
      );
      const [detailRes, draftRes] = await Promise.all([detailReq, draftReq]);
      if (cancelled) return;
      if (detailRes.ok) {
        const detail = detailRes.detail;
        setProject(detail.project);
        setFiles(detail.files);
        // 与解析确认页一致：招标文件/澄清文件中已解析完成（ready）者，优先招标文件，否则第一个。
        const analyzable = detail.files.filter((f) => f.role === 'tender' || f.role === 'clarification');
        const ready = analyzable.filter((f) => f.parseStatus === 'ready');
        const preferred = ready.find((f) => f.role === 'tender') ?? ready[0] ?? null;
        setFileId(preferred ? preferred.fileId : null);
      } else {
        setError(handleErr(detailRes.err));
      }
      if (draftRes.ok) {
        setDraft(draftRes.draft);
      } else if (detailRes.ok) {
        setError(handleErr(draftRes.err));
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [projectId, handleErr]);

  const onGenerate = async () => {
    const targetFileId = fileId;
    if (!targetFileId || generating) return;
    setError(null);
    setNotice(null);
    setGenerating(true);
    try {
      const res = await bidApi.drafts.generate(projectId, { fileId: targetFileId });
      setDraft(res.draft);
      setNotice(`已生成方案初稿（修订 ${res.draft.revision}，共 ${res.draft.sections.length} 个章节）`);
    } catch (err) {
      setError(handleErr(err));
    } finally {
      setGenerating(false);
    }
  };

  const analyzableFiles = useMemo(() => files.filter((f) => f.role === 'tender' || f.role === 'clarification'), [files]);
  const readyFiles = useMemo(() => analyzableFiles.filter((f) => f.parseStatus === 'ready'), [analyzableFiles]);
  const selectedFile = useMemo(() => readyFiles.find((f) => f.fileId === fileId) ?? null, [readyFiles, fileId]);
  const draftFile = useMemo(() => (draft ? files.find((f) => f.fileId === draft.fileId) ?? null : null), [files, draft]);
  const archived = !!project?.archivedAt;
  const canGenerate = !!selectedFile && !archived && !generating;
  const notReadyCount = analyzableFiles.length - readyFiles.length;

  return (
    <div className="bid-page">
      <header className="bid-header">
        <div>
          <a className="bid-back" href="#/study-bid">← 返回项目列表</a>
          <h1 className="bid-h1">{project?.name ?? '标书项目'} · 方案生成</h1>
          <p className="bid-sub">{project?.schoolName || '未填写学校'} · 基于已确认的 18 项关键信息汇总生成结构化方案初稿（不调用文本模型），可在线预览并下载 Markdown</p>
        </div>
        <div className="bid-row">
          <a className="bid-btn" href={`#/study-bid/${projectId}/analysis`}>解析确认</a>
        </div>
      </header>

      <BidStepNav projectId={projectId} active="draft" />

      {archived && <div className="bid-banner bid-banner-warn">项目已归档，仅可查看已有初稿，不能重新生成方案初稿。</div>}
      {notice && <div className="bid-banner bid-banner-ok">{notice}</div>}
      {error && (
        <div className="bid-banner bid-banner-error" role="alert">
          <span>{error.text}</span>
          {error.code === 'bid_analysis_incomplete' && (
            <span><a href={`#/study-bid/${projectId}/analysis`}>前往解析确认</a></span>
          )}
        </div>
      )}

      {loading ? (
        <div className="bid-card"><div className="bid-empty">加载方案生成…</div></div>
      ) : !project ? null : (
        <>
          <div className="bid-card">
            <div className="bid-card-head">
              <div className="bid-card-title">方案初稿生成</div>
              {draft && <span className="bid-badge bid-status-success">已有初稿 · 修订 {draft.revision}</span>}
            </div>

            {analyzableFiles.length === 0 ? (
              <div className="bid-empty">该项目还没有上传文件。请先 <a href={`#/study-bid/${projectId}/upload`}>上传并解析招标文件</a>。</div>
            ) : readyFiles.length === 0 ? (
              <div className="bid-empty">还没有解析完成（ready）的招标文件或澄清文件。请先到 <a href={`#/study-bid/${projectId}/upload`}>上传与解析</a> 等待文件解析完成。</div>
            ) : (
              <>
                <div className="bid-muted">选择生成依据（已解析完成的招标文件或澄清文件）：</div>
                <div className="bid-row bid-row-wrap">
                  {readyFiles.map((f) => (
                    <button
                      key={f.fileId}
                      type="button"
                      className={`bid-file-tab${f.fileId === fileId ? ' is-active' : ''}`}
                      onClick={() => setFileId(f.fileId)}
                      disabled={generating}
                      aria-pressed={f.fileId === fileId}
                    >
                      <span className="bid-tag">{BID_ROLE_LABELS[f.role]}</span>{f.filename}
                    </button>
                  ))}
                </div>
                {notReadyCount > 0 && <div className="bid-muted">另有 {notReadyCount} 个招标/澄清文件尚未解析完成或不可用于分析，暂不可选。</div>}
                <div className="bid-row bid-row-wrap">
                  <button
                    type="button"
                    className="bid-btn bid-btn-primary"
                    onClick={() => void onGenerate()}
                    disabled={!canGenerate}
                    title={archived ? '项目已归档，不能重新生成方案初稿' : undefined}
                  >
                    {generating ? '生成中…' : draft ? BTN_REGEN_LABEL : BTN_IDLE_LABEL}
                  </button>
                  {draft && (
                    <a className="bid-btn" href={bidApi.drafts.downloadUrl(projectId)} download>下载 Markdown</a>
                  )}
                  <span className="bid-muted">生成前请确保所选文件的 18 项关键信息已全部解析确认</span>
                </div>
              </>
            )}
          </div>

          {draft ? (
            <>
              <div className="bid-card">
                <div className="bid-card-head">
                  <div className="bid-card-title">{draft.title || '方案初稿'}</div>
                  <a className="bid-btn" href={bidApi.drafts.downloadUrl(projectId)} download>下载 Markdown</a>
                </div>
                <div className="bid-draft-meta">
                  <span>修订 <strong>{draft.revision}</strong></span>
                  <span>
                    来源文件：
                    {draftFile
                      ? <><span className="bid-tag">{BID_ROLE_LABELS[draftFile.role]}</span> {draftFile.filename}</>
                      : <span className="bid-mono">{draft.fileId}</span>}
                  </span>
                  <span>生成时间 {formatTime(draft.generatedAt)}</span>
                  <span>共 {draft.sections.length} 个章节</span>
                  <span title={draft.inputSignature}>输入签名 <span className="bid-mono">{signatureExcerpt(draft.inputSignature)}</span></span>
                </div>
                {draft.warnings.length > 0 && (
                  <div className="bid-draft-warnings">
                    {draft.warnings.map((w, i) => (
                      <div key={i} className="bid-banner bid-banner-warn">{w}</div>
                    ))}
                  </div>
                )}
              </div>

              {draft.sections.length === 0 ? (
                <div className="bid-draft-section">
                  <div className="bid-draft-section-head">
                    <div className="bid-draft-section-title">方案初稿全文</div>
                  </div>
                  <pre className="bid-draft-pre">{draft.markdown}</pre>
                </div>
              ) : draft.sections.map((section, idx) => {
                const labels = sourceLabels(section.sourceItems);
                return (
                  <article key={section.id} className="bid-draft-section" data-section-id={section.id}>
                    <div className="bid-draft-section-head">
                      <div className="bid-draft-section-title">
                        <span className="bid-item-no">{String(idx + 1).padStart(2, '0')}</span>
                        <span>{section.title}</span>
                      </div>
                      {labels.length > 0 && (
                        <div className="bid-draft-sources">
                          <span className="bid-muted">依据</span>
                          {labels.map((label, i) => <span key={`${section.sourceItems[i]}-${i}`} className="bid-tag">{label}</span>)}
                        </div>
                      )}
                    </div>
                    <pre className="bid-draft-pre">{section.markdown}</pre>
                  </article>
                );
              })}
            </>
          ) : (!error && (
            <div className="bid-card">
              <div className="bid-empty">尚未生成方案初稿。确认 18 项关键信息已全部解析后，点击上方「生成方案初稿」。</div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
