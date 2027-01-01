/** #/study-bid/:projectId/analysis — 十八项解析状态、缺失提示、整份/单项重跑、人工修正。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { bidApi, bidErrorHint, formatTime, BidAuthError, BidConflictError } from '../api.ts';
import { useBidTaskPolling } from '../hooks/useBidTaskPolling.ts';
import { BidStepNav } from '../components/BidStepNav.tsx';
import {
  BID_ITEM_STATUS_LABELS,
  BID_ROLE_LABELS,
  type BidAnalysisProgress,
  type BidAnalysisView,
  type BidFile,
  type BidItem,
  type BidProject,
  type BidTaskPollResponse,
} from '../types.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'submission_unknown']);
const ALL_ITEMS_COUNT = 18;

function isTerminalState(state: string | undefined | null): boolean {
  return !!state && TERMINAL.has(state);
}

function clip(t: string): string {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > 140 ? `${s.slice(0, 140)}…` : s;
}

/** 人工「文字修正」只写 resultMarkdown（结构化 result 保留的是旧值，不展示）；「JSON 修正」会清空 resultMarkdown。 */
function isTextEdit(item: BidItem): boolean {
  // Manual text edit = protected row whose authoritative representation is resultMarkdown.
  // Applies even when the row later becomes stale (editedBy retained) — otherwise a stale
  // manual text would be show cased as the old model JSON.
  return item.editedBy !== null && !!item.resultMarkdown && !!item.resultMarkdown.trim();
}

function summarizeItem(item: BidItem): string {
  if (item.status === 'edited') {
    if (isTextEdit(item)) return clip(item.resultMarkdown!);
    if (item.result != null) return clip(JSON.stringify(item.result));
    return item.error ?? '';
  }
  if (item.resultMarkdown && item.resultMarkdown.trim()) return clip(item.resultMarkdown);
  if (item.result != null) return clip(JSON.stringify(item.result));
  if (item.error) return item.error;
  return '';
}

function editorText(item: BidItem): string {
  if (item.status === 'edited' && !isTextEdit(item) && item.result != null) return JSON.stringify(item.result, null, 2);
  if (isTextEdit(item)) return item.resultMarkdown!;
  if (item.result != null) return JSON.stringify(item.result, null, 2);
  return item.resultMarkdown ?? '';
}

function tryParseJsonObject(text: string): { ok: true; value: Record<string, unknown> } | { ok: false } {
  const t = text.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return { ok: false };
  try {
    const v: unknown = JSON.parse(t);
    if (v && typeof v === 'object' && !Array.isArray(v)) return { ok: true, value: v as Record<string, unknown> };
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

interface EditState {
  fileId: string;
  itemId: string;
  /** Frozen revision the draft was opened against; never advanced by background refreshes. */
  baseRevision: number;
  draft: string;
  saving: boolean;
  error: string | null;
  conflict: BidItem | null;
}

export function BidAnalysisPage({ projectId, onAuthRequired, onLoggedOut }: { projectId: string; onAuthRequired: () => void; onLoggedOut?: () => void }) {
  const [project, setProject] = useState<BidProject | null>(null);
  const [files, setFiles] = useState<BidFile[]>([]);
  const [fileId, setFileId] = useState<string | null>(null);
  const [view, setView] = useState<BidAnalysisView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);
  const notify = useCallback((text: string | null, tone: 'ok' | 'warn' = 'ok') => {
    setNotice(text === null ? null : { text, tone });
  }, []);
  const [trackedTaskId, setTrackedTaskId] = useState<string | null>(null);
  const [creating, setCreating] = useState<'auto' | 'force' | null>(null);
  const [itemBusy, setItemBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [edit, setEdit] = useState<EditState | null>(null);

  const fileIdRef = useRef<string | null>(null);
  fileIdRef.current = fileId;

  const handleErr = useCallback((err: unknown): string => {
    if (err instanceof BidAuthError) { onAuthRequired(); return '登录已失效'; }
    return bidErrorHint(err);
  }, [onAuthRequired]);

  // ---- 初始加载：项目 + 文件 + 默认选中的就绪文件 ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const detail = await bidApi.projects.get(projectId);
        if (cancelled) return;
        setProject(detail.project);
        setFiles(detail.files);
        const analyzable = detail.files.filter((f) => f.role === 'tender' || f.role === 'clarification');
        const ready = analyzable.filter((f) => f.parseStatus === 'ready');
        const preferred = ready.find((f) => f.role === 'tender') ?? ready[0] ?? null;
        setFileId(preferred ? preferred.fileId : null);
        if (!preferred) setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setError(handleErr(err));
        setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, handleErr]);

  const viewReqRef = useRef(0);
  const loadView = useCallback(async (targetFileId: string, opts: { silent?: boolean } = {}) => {
    const reqId = ++viewReqRef.current;
    const isCurrent = (): boolean => reqId === viewReqRef.current && fileIdRef.current === targetFileId && projectId.length > 0;
    if (!opts.silent) { setLoading(true); setView(null); }
    try {
      const v = await bidApi.analysis.view(projectId, targetFileId);
      // Drop late responses from a file the user already switched away from, or older requests.
      if (!isCurrent() || v.fileId !== targetFileId) return null;
      setView(v);
      setError(null);
      if (v.task && !isTerminalState(v.task.state)) setTrackedTaskId(v.task.taskId);
      // Background refresh detected a newer server revision for the item being edited:
      // keep the draft and its frozen baseRevision, surface the conflict explicitly.
      setEdit((e) => {
        if (!e || e.saving || e.fileId !== v.fileId) return e;
        const latest = v.items.find((i) => i.itemId === e.itemId);
        if (!latest || latest.revision === e.baseRevision) return e;
        if (e.conflict && e.conflict.revision === latest.revision) return e;
        return {
          ...e,
          conflict: latest,
          error: e.error ?? '该解析项在编辑期间已被更新：草稿已保留，修订基线未自动推进，请选择如何处理。',
        };
      });
      return v;
    } catch (err) {
      if (!isCurrent()) return null;
      setError(handleErr(err));
      return null;
    } finally {
      if (reqId === viewReqRef.current) setLoading(false);
    }
  }, [projectId, handleErr]);

  useEffect(() => {
    if (!fileId) return;
    fileIdRef.current = fileId;
    setEdit(null);
    setExpanded({});
    notify(null);
    setTrackedTaskId(null);
    void loadView(fileId);
  }, [fileId, loadView, notify]);

  const viewRef = useRef<BidAnalysisView | null>(null);
  viewRef.current = view;

  const onTerminal = useCallback((task: BidTaskPollResponse['task']) => {
    void (async () => {
      const curFileId = fileIdRef.current;
      if (!curFileId) return;
      if (task.fileId && task.fileId !== curFileId) return;
      const v = await loadView(curFileId, { silent: true });
      if (fileIdRef.current !== curFileId) return;
      if (task.state === 'succeeded') {
        const r = (task.resultRef ?? {}) as Partial<BidAnalysisProgress>;
        const ok = r.success ?? 0;
        const failed = r.error ?? 0;
        const discarded = r.discarded ?? 0;
        if (ok === 0 && failed === 0 && discarded > 0) {
          // All-discarded (nothing written; existing results preserved): neutral warning, not a green success.
          const base = `解析任务完成：未写入新结果，${discarded} 项均保留现有内容（结果未变化）`;
          notify(v && v.missing.length > 0 ? `${base}；仍有 ${v.missing.length} 项缺失，可稍后重试` : base, 'warn');
        } else {
          const parts = [`成功 ${ok} 项`];
          if (failed) parts.push(`失败 ${failed} 项`);
          if (discarded) parts.push(`保留现有/丢弃迟到写入 ${discarded} 项`);
          let msg = `解析任务完成：${parts.join('，')}`;
          if (v && v.missing.length > 0) msg += `；仍有 ${v.missing.length} 项缺失，可点击「解析全部缺失项」重试`;
          notify(msg, discarded > 0 && ok === 0 ? 'warn' : 'ok');
        }
      } else if (task.state === 'failed') {
        setError(`解析任务失败：${task.errorMessage ?? task.error?.message ?? task.errorCode ?? '未知原因'}`);
      } else if (task.state === 'cancelled') {
        notify('解析任务已取消');
      } else if (task.state === 'submission_unknown') {
        setError('模型提交状态未知（可能已计费但未返回结果），请先查看当前结果后再决定是否重试');
      }
    })();
  }, [loadView, notify]);

  const poll = useBidTaskPolling(trackedTaskId, onTerminal, onAuthRequired);

  const startAnalysis = async (body: { taskIds?: string[]; force?: boolean }, kind: 'auto' | 'force' | string) => {
    const targetFileId = fileId;
    if (!targetFileId) return;
    setError(null);
    notify(null);
    if (kind === 'auto' || kind === 'force') setCreating(kind); else setItemBusy(kind);
    try {
      const res = await bidApi.analysis.create(projectId, { fileId: targetFileId, ...body });
      // The user may have switched files while the create request was in flight.
      if (fileIdRef.current !== targetFileId) return;
      notify(res.reused ? '已有进行中的解析任务，继续追踪' : `已提交解析任务：${res.itemIds.length} 项`);
      setTrackedTaskId(res.taskId);
      await loadView(targetFileId, { silent: true });
    } catch (err) {
      if (fileIdRef.current === targetFileId) setError(handleErr(err));
    } finally {
      setCreating(null);
      setItemBusy(null);
    }
  };

  const onAutoAll = () => {
    if (!view) return;
    if (view.missing.length === 0) { notify('没有缺失项需要解析'); return; }
    void startAnalysis({}, 'auto');
  };

  const onForceAll = () => {
    if (!view) return;
    const protectedCount = view.items.filter((i) => i.protected).length;
    const msg = `将调用模型重新解析全部 ${ALL_ITEMS_COUNT} 项${protectedCount ? `（${protectedCount} 项人工修正受保护，会被跳过）` : ''}。确定继续吗？`;
    if (!window.confirm(msg)) return;
    void startAnalysis({ force: true }, 'force');
  };

  const onRerunItem = (item: BidItem) => {
    if (item.protected) return;
    void startAnalysis({ taskIds: [item.itemId], force: true }, item.itemId);
  };

  const openEdit = (item: BidItem) => {
    if (!fileId || !view || view.fileId !== fileId) return;
    setEdit({ fileId, itemId: item.itemId, baseRevision: item.revision, draft: editorText(item), saving: false, error: null, conflict: null });
  };

  /** Explicit user choice on conflict: load latest content (discard draft) or rebase the kept draft onto latest revision. */
  const resolveEditConflict = (mode: 'load' | 'keep') => {
    setEdit((e) => {
      if (!e || !e.conflict || e.conflict.itemId !== e.itemId) return e;
      const latest = e.conflict;
      return {
        ...e,
        baseRevision: latest.revision,
        draft: mode === 'load' ? editorText(latest) : e.draft,
        conflict: null,
        error: null,
      };
    });
  };

  const saveEdit = async () => {
    if (!edit) return;
    const editFileId = edit.fileId;
    const itemId = edit.itemId;
    const baseRevision = edit.baseRevision;
    // Save may only proceed while this edit's file is still selected and the view belongs to it.
    if (fileIdRef.current !== editFileId || viewRef.current?.fileId !== editFileId) {
      setEdit((e) => (e && e.fileId === editFileId && e.itemId === itemId ? { ...e, error: '当前选中的文件已切换，草稿未提交；请切回原文件后重试' } : e));
      return;
    }
    const item = viewRef.current.items.find((i) => i.itemId === itemId);
    if (!item) return;
    const draft = edit.draft;
    if (!draft.trim()) { setEdit((e) => (e && e.fileId === editFileId && e.itemId === itemId ? { ...e, error: '请输入修正内容（JSON 或文字说明）' } : e)); return; }
    setEdit((e) => (e && e.fileId === editFileId && e.itemId === itemId ? { ...e, saving: true, error: null } : e));
    try {
      const parsed = tryParseJsonObject(draft);
      // Always submit the frozen baseRevision the draft was written against.
      const body = parsed.ok
        ? { fileId: editFileId, expectedRevision: baseRevision, resultJson: parsed.value, resultMarkdown: null }
        : { fileId: editFileId, expectedRevision: baseRevision, resultMarkdown: draft };
      const res = await bidApi.analysis.patchItem(projectId, itemId, body);
      if (fileIdRef.current !== editFileId) return;
      setView((v) => (v && v.fileId === editFileId ? { ...v, items: v.items.map((it) => (it.itemId === res.item.itemId ? res.item : it)) } : v));
      setEdit((e) => (e && e.fileId === editFileId && e.itemId === itemId && e.baseRevision === baseRevision ? null : e));
      notify(`已保存「${item.label}」的人工修正`);
      await loadView(editFileId, { silent: true });
    } catch (err) {
      if (err instanceof BidAuthError) { onAuthRequired(); return; }
      if (err instanceof BidConflictError && err.code === 'bid_analysis_conflict') {
        const cur = (err.payload.current ?? null) as BidItem | null;
        if (fileIdRef.current !== editFileId) return;
        // Keep draft AND frozen baseRevision; latest content is shown as conflict only.
        setEdit((e) => (e && e.fileId === editFileId && e.itemId === itemId
          ? { ...e, saving: false, error: '该解析项已被其他人或更新版本修改：已展示服务端最新内容，未覆盖。请核对后选择如何处理。', conflict: cur }
          : e));
        if (cur) {
          setView((v) => (v && v.fileId === editFileId ? { ...v, items: v.items.map((it) => (it.itemId === cur.itemId ? cur : it)) } : v));
        } else {
          await loadView(editFileId, { silent: true });
        }
        return;
      }
      if (fileIdRef.current !== editFileId) return;
      setEdit((e) => (e && e.fileId === editFileId && e.itemId === itemId ? { ...e, saving: false, error: bidErrorHint(err) } : e));
    }
  };

  const analyzableFiles = useMemo(() => files.filter((f) => f.role === 'tender' || f.role === 'clarification'), [files]);
  const readyFiles = useMemo(() => analyzableFiles.filter((f) => f.parseStatus === 'ready'), [analyzableFiles]);
  const currentFile = useMemo(() => files.find((f) => f.fileId === fileId) ?? null, [files, fileId]);
  const archived = !!project?.archivedAt;
  const pollProgress = poll.task?.progress as Partial<BidAnalysisProgress> | null | undefined;
  const viewProgress = view?.progress ?? null;
  const modelDone = view ? view.items.filter((i) => i.status === 'success').length : 0;
  const editedCount = view ? view.items.filter((i) => i.status === 'edited').length : 0;
  const errorCount = view ? view.items.filter((i) => i.status === 'error').length : 0;
  const staleCount = view ? view.items.filter((i) => i.status === 'stale').length : 0;
  const analyzableMissing = view ? view.missing.filter((id) => { const it = view.items.find((i) => i.itemId === id); return it && !it.protected; }).length : 0;
  const running = poll.polling || (!!view?.task && !isTerminalState(view.task.state));

  return (
    <div className="bid-page">
      <header className="bid-header">
        <div>
          <a className="bid-back" href="#/study-bid">← 返回项目列表</a>
          <h1 className="bid-h1">{project?.name ?? '标书项目'} · 解析确认</h1>
          <p className="bid-sub">{project?.schoolName || '未填写学校'} · 核对 18 项关键信息，缺失项可重跑，模型结果可人工修正</p>
        </div>
        <div className="bid-row">
          <a className="bid-btn" href={`#/study-bid/${projectId}/upload`}>上传与解析</a>
          <a className="bid-btn bid-btn-primary" href={`#/study-bid/${projectId}/draft`}>下一步：方案生成</a>
          {onLoggedOut && <button type="button" className="bid-btn bid-btn-ghost" onClick={onLoggedOut}>退出登录</button>}
        </div>
      </header>

      <BidStepNav projectId={projectId} active="analysis" />

      {archived && <div className="bid-banner bid-banner-warn">项目已归档，仅可查看，不能发起解析或保存修正。</div>}
      {notice && <div className={`bid-banner ${notice.tone === 'warn' ? 'bid-banner-warn' : 'bid-banner-ok'}`}>{notice.text}</div>}
      {error && <div className="bid-banner bid-banner-error" role="alert">{error}</div>}

      {analyzableFiles.length === 0 ? (
        <div className="bid-card"><div className="bid-empty">该项目还没有上传文件。请先 <a href={`#/study-bid/${projectId}/upload`}>上传并解析招标文件</a>。</div></div>
      ) : readyFiles.length === 0 ? (
        <div className="bid-card"><div className="bid-empty">还没有解析完成（ready）的招标文件或澄清文件。请先到 <a href={`#/study-bid/${projectId}/upload`}>上传与解析</a> 等待文件解析完成。</div></div>
      ) : (
        <>
          <div className="bid-card">
            <div className="bid-card-head">
              <div className="bid-row bid-row-wrap">
                {analyzableFiles.map((f) => (
                  <button
                    key={f.fileId}
                    type="button"
                    className={`bid-file-tab${f.fileId === fileId ? ' is-active' : ''}`}
                    onClick={() => setFileId(f.fileId)}
                    disabled={f.parseStatus !== 'ready'}
                    title={f.parseStatus !== 'ready' ? `文件${BID_ROLE_LABELS[f.role]}尚未解析完成` : undefined}
                  >
                    <span className="bid-tag">{BID_ROLE_LABELS[f.role]}</span>{f.filename}
                  </button>
                ))}
              </div>
              {currentFile && <div className="bid-muted">文本签名 <span className="bid-mono">{view?.signature ?? '…'}</span> · 提示词版本 <span className="bid-mono">{view?.promptVersion ?? '…'}</span></div>}
            </div>
            {view && (
              <div className="bid-analysis-bar">
                <div className="bid-stats">
                  <span className="bid-stat bid-status-success">模型结果 {modelDone}</span>
                  <span className="bid-stat bid-status-edited">人工已修正 {editedCount}</span>
                  <span className="bid-stat bid-status-error">解析失败 {errorCount}</span>
                  <span className="bid-stat bid-status-stale">已过期 {staleCount}</span>
                  <span className="bid-stat bid-status-missing">缺失 {view.missing.length}</span>
                </div>
                <div className="bid-row bid-row-wrap">
                  <button type="button" className="bid-btn bid-btn-primary" onClick={onAutoAll} disabled={archived || running || creating !== null || view.missing.length === 0}>
                    {creating === 'auto' ? '提交中…' : `解析全部缺失项（${view.missing.length}）`}
                  </button>
                  <button type="button" className="bid-btn" onClick={onForceAll} disabled={archived || running || creating !== null}>
                    {creating === 'force' ? '提交中…' : `重新解析全部（${ALL_ITEMS_COUNT} 项）`}
                  </button>
                </div>
              </div>
            )}
            {view && view.needsReview.length > 0 && (
              <div className="bid-banner bid-banner-warn">
                以下人工修正项因源文件内容变化已过期，模型不会自动覆盖，请复核后重新保存：
                {view.needsReview.map((id) => view.items.find((i) => i.itemId === id)?.label ?? id).join('、')}
              </div>
            )}
            {view && view.missing.length > 0 && analyzableMissing === 0 && (
              <div className="bid-banner bid-banner-info">缺失项全部为受保护的人工修正项或源内容已变更的项，模型不会覆盖，请人工复核。</div>
            )}
          </div>

          {trackedTaskId && (
            <div className="bid-card" aria-live="polite">
              <div className="bid-card-head">
                <div className="bid-card-title">解析任务 <span className="bid-mono">{trackedTaskId}</span></div>
                <div className="bid-row">
                  <span className={`bid-badge bid-task-${poll.task?.state ?? view?.task?.state ?? 'pending'}`}>{poll.polling ? '轮询中' : poll.task?.state ?? view?.task?.state ?? '连接中'}</span>
                  {poll.polling && <button type="button" className="bid-btn bid-btn-ghost" onClick={poll.stop}>停止追踪</button>}
                </div>
              </div>
              {(pollProgress || viewProgress) && (
                <div className="bid-progress">
                  <span>进度 {pollProgress?.done ?? viewProgress?.done ?? 0} / {pollProgress?.total ?? viewProgress?.total ?? ALL_ITEMS_COUNT}</span>
                  <span>成功 {pollProgress?.success ?? viewProgress?.success ?? 0}</span>
                  <span>失败 {pollProgress?.error ?? viewProgress?.error ?? 0}</span>
                  <span>丢弃 {pollProgress?.discarded ?? viewProgress?.discarded ?? 0}</span>
                  <div className="bid-progress-track"><div className="bid-progress-fill" style={{ width: `${Math.min(100, Math.round(100 * ((pollProgress?.done ?? viewProgress?.done ?? 0) / Math.max(1, pollProgress?.total ?? viewProgress?.total ?? ALL_ITEMS_COUNT))))}%` }} /></div>
                </div>
              )}
              {(poll.task?.state === 'failed' || poll.task?.state === 'submission_unknown') && (
                <div className="bid-banner bid-banner-error">{poll.task.errorMessage ?? poll.task.error?.message ?? poll.task.errorCode ?? '任务失败'}</div>
              )}
              {poll.error && <div className="bid-banner bid-banner-warn">{poll.error}</div>}
              <div className="bid-logs">
                {poll.logs.length === 0 ? <div className="bid-log-empty">暂无日志</div> : poll.logs.map((l) => (
                  <div key={l.seq} className="bid-log-line"><span className="bid-log-at">{formatTime(l.at)}</span>{l.message}</div>
                ))}
              </div>
            </div>
          )}

          {loading && !view ? (
            <div className="bid-card"><div className="bid-empty">加载解析结果…</div></div>
          ) : view ? (
            <div className="bid-items">
              {view.items.map((item, idx) => {
                const isOpen = !!expanded[item.itemId];
                const editing = !!edit && edit.itemId === item.itemId && edit.fileId === view.fileId;
                const summary = summarizeItem(item);
                return (
                  <article key={item.itemId} className={`bid-item bid-item-${item.status}`} data-item-id={item.itemId}>
                    <div className="bid-item-head">
                      <div className="bid-item-title">
                        <span className="bid-item-no">{String(idx + 1).padStart(2, '0')}</span>
                        <span className="bid-item-label">{item.label}</span>
                        <span className={`bid-badge bid-status-${item.status}`}>{BID_ITEM_STATUS_LABELS[item.status]}</span>
                        {item.protected && <span className="bid-tag bid-tag-protect" title="人工修正项受保护，模型重跑不会覆盖">人工保护</span>}
                        {item.revision > 0 && <span className="bid-muted bid-small">修订 {item.revision}</span>}
                      </div>
                      <div className="bid-item-actions">
                        <button type="button" className="bid-btn bid-btn-sm" onClick={() => setExpanded((m) => ({ ...m, [item.itemId]: !m[item.itemId] }))}>{isOpen ? '收起' : '查看详情'}</button>
                        <button
                          type="button"
                          className="bid-btn bid-btn-sm"
                          onClick={() => onRerunItem(item)}
                          disabled={archived || running || item.protected || item.status === 'missing' || itemBusy !== null}
                          title={item.protected ? '人工修正项受保护，模型不会覆盖；可直接人工修正' : item.status === 'missing' ? '该项尚无结果行，请先「解析全部缺失项」' : undefined}
                        >
                          {itemBusy === item.itemId ? '提交中…' : '重新解析该项'}
                        </button>
                        <button
                          type="button"
                          className="bid-btn bid-btn-sm"
                          onClick={() => (editing ? setEdit(null) : openEdit(item))}
                          disabled={archived || item.status === 'missing' || !!edit?.saving}
                          title={item.status === 'missing' ? '该项尚无可修正的结果，请先解析' : undefined}
                        >
                          {editing ? '取消修正' : '人工修正'}
                        </button>
                      </div>
                    </div>

                    {item.status === 'error' && item.error && <div className="bid-item-error">错误：{item.error}</div>}
                    {item.status === 'stale' && !item.protected && <div className="bid-item-error">源文件内容已变化，该项结果已过期，可重新解析。</div>}
                    {item.status === 'missing' && <div className="bid-muted">尚未解析。点击上方「解析全部缺失项」或稍后重试。</div>}
                    {summary && !editing && <div className="bid-item-summary">{summary}</div>}

                    {isOpen && (
                      <div className="bid-item-detail">
                        {!isTextEdit(item) && (
                          <div className="bid-detail-block">
                            <div className="bid-detail-title">结构化结果（result）</div>
                            <pre className="bid-json">{item.result != null ? JSON.stringify(item.result, null, 2) : '（无）'}</pre>
                          </div>
                        )}
                        {item.resultMarkdown && (
                          <div className="bid-detail-block">
                            <div className="bid-detail-title">{isTextEdit(item) ? '人工文字修正（resultMarkdown）' : '文字说明（resultMarkdown）'}</div>
                            <pre className="bid-json bid-json-text">{item.resultMarkdown}</pre>
                          </div>
                        )}
                        <div className="bid-detail-meta">
                          <span>更新于 {formatTime(item.updatedAt)}</span>
                          {item.editedBy && <span>修正人 {item.editedBy}</span>}
                          <span className="bid-mono">签名 {item.inputSignature || '—'}</span>
                        </div>
                      </div>
                    )}

                    {editing && edit && (
                      <div className="bid-editor">
                        <div className="bid-editor-tip">输入合法 JSON 对象将保存为结构化结果（result，并清空旧的模型文字说明）；输入普通文字将保存为文字修正（resultMarkdown）。保存后该项变为「人工已修正」，模型重跑不会覆盖。</div>
                        <textarea className="bid-textarea" rows={8} value={edit.draft} onChange={(e) => setEdit({ ...edit, draft: e.target.value })} disabled={edit.saving} aria-label={`${item.label} 人工修正内容`} />
                        {edit.conflict && (
                          <div className="bid-banner bid-banner-warn" role="alert">
                            <div>服务端最新内容（修订 {edit.conflict.revision}，{BID_ITEM_STATUS_LABELS[edit.conflict.status]}）：{summarizeItem(edit.conflict) || '（无内容）'}</div>
                            <div className="bid-small">你的草稿仍保留在输入框中（草稿基于修订 {edit.baseRevision}），系统没有自动覆盖服务端，也没有自动改变你的修订基线。请明确选择：</div>
                            <div className="bid-row bid-row-wrap">
                              <button type="button" className="bid-btn bid-btn-sm" onClick={() => resolveEditConflict('load')} disabled={edit.saving}>载入最新内容（放弃草稿）</button>
                              <button type="button" className="bid-btn bid-btn-sm" onClick={() => resolveEditConflict('keep')} disabled={edit.saving}>保留我的草稿并基于最新版重新保存</button>
                            </div>
                          </div>
                        )}
                        {edit.error && <div className="bid-banner bid-banner-error" role="alert">{edit.error}</div>}
                        <div className="bid-row">
                          <button type="button" className="bid-btn bid-btn-primary" onClick={() => void saveEdit()} disabled={edit.saving}>{edit.saving ? '保存中…' : `保存修正（基于修订 ${edit.baseRevision}）`}</button>
                          <button type="button" className="bid-btn bid-btn-ghost" onClick={() => setEdit(null)} disabled={edit.saving}>取消</button>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
