/** #/study-bid — 标书项目列表：新建、归档、进入上传页。 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { bidApi, bidErrorHint, formatTime, BidAuthError } from '../api.ts';
import { BID_STAGE_LABELS, type BidProject } from '../types.ts';

export function BidProjectsPage({ onAuthRequired }: { onAuthRequired: () => void }) {
  const [items, setItems] = useState<BidProject[]>([]);
  const [total, setTotal] = useState(0);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [schoolName, setSchoolName] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bidApi.projects.list({ limit: 100, includeArchived });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      if (err instanceof BidAuthError) { onAuthRequired(); return; }
      setError(bidErrorHint(err));
    } finally {
      setLoading(false);
    }
  }, [includeArchived, onAuthRequired]);

  useEffect(() => { void load(); }, [load]);

  const onCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError('请填写项目名称'); return; }
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await bidApi.projects.create({ name: name.trim(), ...(schoolName.trim() ? { schoolName: schoolName.trim() } : {}) });
      setName('');
      setSchoolName('');
      setNotice(`已创建项目「${res.project.name}」，可点击进入上传文件`);
      await load();
    } catch (err) {
      if (err instanceof BidAuthError) { onAuthRequired(); return; }
      setError(bidErrorHint(err));
    } finally {
      setCreating(false);
    }
  };

  const onArchive = async (p: BidProject) => {
    if (!window.confirm(`确定归档项目「${p.name}」吗？归档后不可再修改。`)) return;
    setError(null);
    try {
      await bidApi.projects.archive(p.projectId);
      setNotice(`项目「${p.name}」已归档`);
      await load();
    } catch (err) {
      if (err instanceof BidAuthError) { onAuthRequired(); return; }
      setError(bidErrorHint(err));
    }
  };

  return (
    <div className="bid-page">
      <header className="bid-header">
        <div>
          <h1 className="bid-h1">研学标书</h1>
          <p className="bid-sub">上传招标文件，自动解析 18 项关键信息，支持人工复核与修正。</p>
        </div>
      </header>

      <form className="bid-card bid-create" onSubmit={onCreate}>
        <div className="bid-card-title">新建标书项目</div>
        <div className="bid-row bid-row-wrap">
          <input className="bid-input bid-grow" placeholder="项目名称（必填）" aria-label="项目名称" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          <input className="bid-input bid-grow" placeholder="学校名称（可选）" aria-label="学校名称" value={schoolName} onChange={(e) => setSchoolName(e.target.value)} maxLength={120} />
          <button type="submit" className="bid-btn bid-btn-primary" disabled={creating}>{creating ? '创建中…' : '新建项目'}</button>
        </div>
      </form>

      {notice && <div className="bid-banner bid-banner-ok">{notice}</div>}
      {error && <div className="bid-banner bid-banner-error" role="alert">{error}</div>}

      <div className="bid-card">
        <div className="bid-card-head">
          <div className="bid-card-title">我的项目 <span className="bid-count">{total}</span></div>
          <label className="bid-check"><input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} /> 显示已归档</label>
        </div>
        {loading ? (
          <div className="bid-empty">加载中…</div>
        ) : items.length === 0 ? (
          <div className="bid-empty">还没有标书项目，先在上方新建一个吧。</div>
        ) : (
          <ul className="bid-proj-list">
            {items.map((p) => (
              <li key={p.projectId} className={`bid-proj-row${p.archivedAt ? ' is-archived' : ''}`}>
                <a className="bid-proj-main" href={`#/study-bid/${p.projectId}/upload`}>
                  <div className="bid-proj-name">{p.name}{p.archivedAt && <span className="bid-tag">已归档</span>}</div>
                  <div className="bid-proj-meta">
                    <span>{p.schoolName || '未填写学校'}</span>
                    <span className={`bid-badge bid-stage-${p.stage}`}>{BID_STAGE_LABELS[p.stage]}</span>
                    <span>更新于 {formatTime(p.updatedAt)}</span>
                  </div>
                </a>
                <div className="bid-proj-actions">
                  <a className="bid-btn" href={`#/study-bid/${p.projectId}/upload`}>进入</a>
                  {!p.archivedAt && <button type="button" className="bid-btn bid-btn-danger" onClick={() => onArchive(p)}>归档</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
