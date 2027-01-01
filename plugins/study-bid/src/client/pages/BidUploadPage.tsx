/** #/study-bid/:projectId/upload — 上传文件、查看解析状态与任务日志、预览 Markdown。 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { bidApi, bidErrorHint, formatBytes, formatTime, BidAuthError } from '../api.ts';
import { useBidTaskPolling } from '../hooks/useBidTaskPolling.ts';
import { BidStepNav } from '../components/BidStepNav.tsx';
import {
  BID_PARSE_STATUS_LABELS,
  BID_ROLE_LABELS,
  type BidFile,
  type BidFileContent,
  type BidFileRole,
  type BidProject,
  type BidTaskPollResponse,
} from '../types.ts';

const ROLES: BidFileRole[] = ['tender', 'original_plan', 'clarification', 'reference'];
const PREVIEW_LINES = 200;

interface PreviewState {
  fileId: string;
  filename: string;
  content: BidFileContent | null;
  loading: boolean;
  error: string | null;
  expanded: boolean;
}

export function BidUploadPage({ projectId, onAuthRequired, onLoggedOut }: { projectId: string; onAuthRequired: () => void; onLoggedOut?: () => void }) {
  const [project, setProject] = useState<BidProject | null>(null);
  const [files, setFiles] = useState<BidFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [role, setRole] = useState<BidFileRole>('tender');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [trackedTaskId, setTrackedTaskId] = useState<string | null>(null);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const trackedTaskIdRef = useRef<string | null>(null);
  const trackedTerminalRef = useRef(false);

  const handleErr = useCallback((err: unknown) => {
    if (err instanceof BidAuthError) { onAuthRequired(); return; }
    setError(bidErrorHint(err));
  }, [onAuthRequired]);

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    try {
      const detail = await bidApi.projects.get(projectId);
      setProject(detail.project);
      setFiles(detail.files);
      setError(null);
      const active = detail.activeParseTask;
      if (active && active.state !== 'succeeded' && active.state !== 'failed' && active.state !== 'cancelled' && active.state !== 'submission_unknown') {
        // Resume the active parse task; also switch when the currently tracked task
        // already reached a terminal state (or none is tracked yet).
        const cur = trackedTaskIdRef.current;
        if (!cur || (cur !== active.taskId && trackedTerminalRef.current)) {
          trackedTaskIdRef.current = active.taskId;
          trackedTerminalRef.current = false;
          setTrackedTaskId(active.taskId);
        }
      }
      return detail;
    } catch (err) {
      if (err instanceof BidAuthError) { onAuthRequired(); return null; }
      setError(bidErrorHint(err));
      return null;
    } finally {
      setLoading(false);
    }
  }, [projectId, onAuthRequired]);

  useEffect(() => { void load(); }, [load]);

  const previewRef = useRef<PreviewState | null>(null);
  previewRef.current = preview;

  const loadPreview = useCallback(async (fileId: string, filename: string) => {
    setPreview({ fileId, filename, content: null, loading: true, error: null, expanded: false });
    try {
      const content = await bidApi.files.content(fileId);
      setPreview((cur) => (cur && cur.fileId === fileId ? { ...cur, content, loading: false } : cur));
    } catch (err) {
      if (err instanceof BidAuthError) { onAuthRequired(); return; }
      setPreview((cur) => (cur && cur.fileId === fileId ? { ...cur, loading: false, error: bidErrorHint(err) } : cur));
    }
  }, [onAuthRequired]);

  const onTerminal = useCallback((task: BidTaskPollResponse['task']) => {
    if (trackedTaskIdRef.current === task.taskId) trackedTerminalRef.current = true;
    void (async () => {
      await load({ silent: true });
      if (task.state === 'succeeded') setNotice('解析完成，可预览文本或进入「解析确认」');
      else if (task.state === 'failed') setError(`解析失败：${task.errorMessage ?? task.error?.message ?? task.errorCode ?? '未知原因'}。可点击「重新解析」重试`);
      else if (task.state === 'cancelled') setNotice('解析任务已取消');
      // 当前预览的文件刚解析完成则刷新其正文
      const cur = previewRef.current;
      if (cur && cur.fileId === task.fileId && !cur.content) void loadPreview(cur.fileId, cur.filename);
    })();
  }, [load, loadPreview]);

  const poll = useBidTaskPolling(trackedTaskId, onTerminal, onAuthRequired);

  const onPick = (f: File | null) => {
    setSelectedFile(f);
    setNotice(null);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) onPick(f);
  };

  const onUpload = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!selectedFile) { setError('请先选择要上传的文件（支持 PDF / Word / Excel / TXT / Markdown）'); return; }
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await bidApi.files.upload(projectId, selectedFile, role);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice(res.reused ? '该文件已有进行中的解析任务，继续追踪' : '上传成功，正在解析…');
      trackedTaskIdRef.current = res.taskId;
      trackedTerminalRef.current = false;
      await load({ silent: true });
      setTrackedTaskId(res.taskId);
    } catch (err) {
      handleErr(err);
    } finally {
      setUploading(false);
    }
  };

  const onReparse = async (f: BidFile) => {
    setBusyFileId(f.fileId);
    setError(null);
    setNotice(null);
    try {
      const res = await bidApi.files.reparse(f.fileId);
      setNotice(res.reused ? '已有进行中的解析任务，继续追踪' : `已开始重新解析「${f.filename}」`);
      trackedTaskIdRef.current = res.taskId;
      trackedTerminalRef.current = false;
      await load({ silent: true });
      setTrackedTaskId(res.taskId);
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyFileId(null);
    }
  };

  const onDelete = async (f: BidFile) => {
    if (!window.confirm(`确定删除文件「${f.filename}」吗？其解析结果与已分析的 18 项内容将一并删除。`)) return;
    setBusyFileId(f.fileId);
    setError(null);
    setNotice(null);
    try {
      await bidApi.files.remove(f.fileId);
      if (preview?.fileId === f.fileId) setPreview(null);
      setNotice(`已删除「${f.filename}」`);
      await load({ silent: true });
    } catch (err) {
      handleErr(err);
    } finally {
      setBusyFileId(null);
    }
  };

  const readyCount = useMemo(() => files.filter((f) => f.parseStatus === 'ready').length, [files]);
  const previewText = useMemo(() => {
    if (!preview?.content) return '';
    const lines = preview.content.markdown.split('\n');
    return preview.expanded ? preview.content.markdown : lines.slice(0, PREVIEW_LINES).join('\n');
  }, [preview]);
  const previewTotalLines = preview?.content ? preview.content.markdown.split('\n').length : 0;
  const archived = !!project?.archivedAt;

  if (loading && !project) {
    return <div className="bid-page"><div className="bid-card"><div className="bid-empty">加载项目…</div></div></div>;
  }

  return (
    <div className="bid-page">
      <header className="bid-header">
        <div>
          <a className="bid-back" href="#/study-bid">← 返回项目列表</a>
          <h1 className="bid-h1">{project?.name ?? '标书项目'}</h1>
          <p className="bid-sub">{project?.schoolName || '未填写学校'} · 上传招标文件等材料并等待解析完成</p>
        </div>
        {onLoggedOut && <button type="button" className="bid-btn bid-btn-ghost" onClick={onLoggedOut}>退出登录</button>}
      </header>

      <BidStepNav projectId={projectId} active="upload" />

      {archived && <div className="bid-banner bid-banner-warn">项目已归档，仅可查看，不能上传、重新解析或删除。</div>}
      {notice && <div className="bid-banner bid-banner-ok">{notice}</div>}
      {error && <div className="bid-banner bid-banner-error" role="alert">{error}</div>}

      <form className="bid-card" onSubmit={onUpload}>
        <div className="bid-card-title">上传文件</div>
        {!archived && (
          <>
            <div
              className={`bid-drop${dragOver ? ' is-over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
            >
              <input
                ref={fileInputRef}
                type="file"
                className="bid-file-input"
                accept=".pdf,.docx,.xlsx,.txt,.md,.markdown,.csv"
                onChange={(e) => onPick(e.target.files && e.target.files[0] ? e.target.files[0] : null)}
                onClick={(e) => e.stopPropagation()}
              />
              <div className="bid-drop-main">{selectedFile ? `已选择：${selectedFile.name}（${formatBytes(selectedFile.size)}）` : '拖拽文件到此处，或点击选择文件'}</div>
              <div className="bid-drop-hint">支持 PDF、Word（.docx）、Excel（.xlsx）、TXT、Markdown、CSV，单个文件不超过 32MB</div>
            </div>
            <div className="bid-row bid-row-wrap bid-upload-bar">
              <label className="bid-field bid-field-inline">
                <span>文件类型</span>
                <select className="bid-input bid-select" value={role} onChange={(e) => setRole(e.target.value as BidFileRole)} aria-label="文件类型">
                  {ROLES.map((r) => <option key={r} value={r}>{BID_ROLE_LABELS[r]}</option>)}
                </select>
              </label>
              <button type="submit" className="bid-btn bid-btn-primary" disabled={uploading || !selectedFile}>
                {uploading ? '上传中…' : '上传并解析'}
              </button>
            </div>
          </>
        )}
      </form>

      <div className="bid-card">
        <div className="bid-card-head">
          <div className="bid-card-title">文件列表 <span className="bid-count">{files.length}</span></div>
          <a className={`bid-btn${readyCount > 0 ? ' bid-btn-primary' : ' is-disabled'}`} href={`#/study-bid/${projectId}/analysis`} aria-disabled={readyCount === 0} title={readyCount === 0 ? '至少有一个文件解析完成后才能进入解析确认' : undefined}>
            下一步：解析确认{readyCount > 0 ? `（${readyCount} 个就绪）` : ''}
          </a>
        </div>
        {files.length === 0 ? (
          <div className="bid-empty">还没有文件。拖拽或点击上方区域上传招标文件，系统会自动解析为 Markdown 文本。</div>
        ) : (
          <ul className="bid-file-list">
            {files.map((f) => (
              <li key={f.fileId} className="bid-file-row">
                <div className="bid-file-main">
                  <div className="bid-file-name">
                    <span className="bid-tag">{BID_ROLE_LABELS[f.role]}</span>
                    <span className="bid-filename">{f.filename}</span>
                    <span className={`bid-badge bid-status-${f.parseStatus}`}>{BID_PARSE_STATUS_LABELS[f.parseStatus]}</span>
                  </div>
                  <div className="bid-file-meta">
                    <span>{formatBytes(f.byteSize)}</span>
                    {f.lineCount != null && <span>{f.lineCount} 行</span>}
                    {f.parser && <span>解析器：{f.parser}</span>}
                    <span>上传于 {formatTime(f.createdAt)}</span>
                    {f.updatedAt !== f.createdAt && <span>更新于 {formatTime(f.updatedAt)}</span>}
                  </div>
                  {f.parseStatus === 'failed' && (f.parseError?.message || f.parseError?.code) && (
                    <div className="bid-file-error">解析失败：{f.parseError.message ?? f.parseError.code}</div>
                  )}
                  {f.parseStatus === 'needs_ocr' && (
                    <div className="bid-file-error">该 PDF 几乎不含可提取文字（可能是扫描件）。请上传文字版 PDF 或 Word 文件。</div>
                  )}
                </div>
                <div className="bid-file-actions">
                  <button type="button" className="bid-btn" onClick={() => void loadPreview(f.fileId, f.filename)} disabled={f.parseStatus === 'pending' || f.parseStatus === 'parsing'}>预览</button>
                  <button type="button" className="bid-btn" onClick={() => void onReparse(f)} disabled={archived || busyFileId === f.fileId || f.parseStatus === 'pending' || f.parseStatus === 'parsing'}>{busyFileId === f.fileId ? '处理中…' : '重新解析'}</button>
                  <button type="button" className="bid-btn bid-btn-danger" onClick={() => void onDelete(f)} disabled={archived || busyFileId === f.fileId}>删除</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {trackedTaskId && (
        <div className="bid-card" aria-live="polite">
          <div className="bid-card-head">
            <div className="bid-card-title">解析任务 <span className="bid-mono">{trackedTaskId}</span></div>
            <div className="bid-row">
              <span className={`bid-badge bid-task-${poll.task?.state ?? 'pending'}`}>{poll.polling ? '轮询中' : poll.task ? poll.task.state : '连接中'}</span>
              {poll.polling && <button type="button" className="bid-btn bid-btn-ghost" onClick={poll.stop}>停止追踪</button>}
            </div>
          </div>
          {poll.task?.progress && (
            <div className="bid-progress">
              <span>进度 {String(poll.task.progress.done ?? 0)} / {String(poll.task.progress.total ?? 0)}</span>
            </div>
          )}
          {poll.task?.state === 'failed' && (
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

      {preview && (
        <div className="bid-card">
          <div className="bid-card-head">
            <div className="bid-card-title">文本预览 · <span className="bid-filename">{preview.filename}</span></div>
            <div className="bid-row">
              {preview.content && previewTotalLines > PREVIEW_LINES && (
                <button type="button" className="bid-btn" onClick={() => setPreview((cur) => (cur ? { ...cur, expanded: !cur.expanded } : cur))}>
                  {preview.expanded ? `收起（只看前 ${PREVIEW_LINES} 行）` : `展开全部（共 ${previewTotalLines} 行）`}
                </button>
              )}
              {preview.content && <button type="button" className="bid-btn" onClick={() => void loadPreview(preview.fileId, preview.filename)}>刷新</button>}
              <button type="button" className="bid-btn bid-btn-ghost" onClick={() => setPreview(null)}>关闭</button>
            </div>
          </div>
          {preview.loading && <div className="bid-empty">加载文本中…</div>}
          {preview.error && <div className="bid-banner bid-banner-error" role="alert">{preview.error}</div>}
          {preview.content && (
            <>
              <div className="bid-preview-meta">
                <span>共 {preview.content.lineCount} 行</span>
                {!preview.expanded && previewTotalLines > PREVIEW_LINES && <span>当前显示前 {PREVIEW_LINES} 行</span>}
                {preview.content.warnings.length > 0 && <span className="bid-warn-text">提示：{preview.content.warnings.join('；')}</span>}
              </div>
              <pre className="bid-md-preview">{previewText}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}
