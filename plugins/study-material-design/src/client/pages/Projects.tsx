/**
 * 项目空间 — 一次研学活动的共享信息 + 物料清单进度。
 *
 * Dashboard follows the Recraft pattern: status tabs, a sort dropdown, a
 * leading "create new project" card, then one card per project. The detail
 * sub-view lives on the same route with `#/projects?id=xxx` so it survives a
 * refresh and the browser back button.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ApiError,
  ApiUnreachable,
  planApi,
  request,
  type PlanConfidence,
  type PlanParseResult,
} from './api.ts';
import {
  projectApi,
  type CreateProjectInput,
  type MaterialCounts,
  type Project,
  type ProjectListItem,
  type ProjectMaterial,
  type ProjectMaterialStatus,
  type ProjectStatus,
} from './api-projects.ts';
import { getMaterial, type MaterialId } from './materials.ts';
import { ContextHubCards } from './ContextHubCards.tsx';
import { deskEnabled } from '../desk/api.ts';
import { openDesk } from '../desk/entry.ts';
import { inkEnabled } from '../ink.ts';
import { Dropdown, IconDots, Menu, Modal, toast } from './kit.tsx';
import type { MenuItem } from './kit.tsx';
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  Copy,
  FileText,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';

/* ---------------------------------------------------------------- helpers */

function errText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof ApiUnreachable) return '无法连接后端服务，请确认服务已启动';
  return err instanceof Error ? err.message : '未知错误';
}

function relTime(ts: number): string {
  const d = Date.now() - ts;
  if (d < 60_000) return '刚刚';
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`;
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`;
  if (d < 7 * 86_400_000) return `${Math.floor(d / 86_400_000)} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
}

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
}

function materialName(id: string): string {
  return getMaterial(id as MaterialId)?.name ?? id;
}

const MATERIAL_STATUS_LABEL: Record<ProjectMaterialStatus, string> = {
  pending: '待生成',
  generating: '生成中',
  done: '已完成',
  failed: '失败',
};

const CONFIDENCE_LABEL: Record<PlanConfidence, string> = {
  high: '原文明确',
  medium: '需核对',
  low: '置信度低',
  none: '未提及',
};

/* harness 里没有 hash 路由：列表 / 详情用组件 state 切换。 */
let setActiveId: ((id: string | null) => void) | null = null;
function openProject(id: string) { setActiveId?.(id); }
function closeProject() { setActiveId?.(null); }

/* ---------------------------------------------------------------- entry */

type OpenChat = (id: string, name: string) => Promise<void>;

export function ProjectsPage({ select, openChat }: { select?: (id: string | null) => void; openChat: OpenChat }) {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    setActiveId = setId;
    return () => { setActiveId = null; };
  }, []);
  return id ? <ProjectDetail id={id} openChat={openChat} /> : <ProjectDashboard select={select} />;
}

/* ---------------------------------------------------------------- dashboard */

type SortKey = 'updated' | 'created' | 'name';
type FilterKey = 'all' | ProjectStatus;

const SORTS: { value: SortKey; label: string; hint: string }[] = [
  { value: 'updated', label: '最近更新', hint: '按修改时间排序' },
  { value: 'created', label: '最近创建', hint: '按创建时间排序' },
  { value: 'name', label: '名称排序', hint: '按项目名排序' },
];

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'archived', label: '已归档' },
];

function ProjectDashboard({ select }: { select?: (id: string | null) => void }) {
  const [projects, setProjects] = useState<ProjectListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [sort, setSort] = useState<SortKey>('updated');
  const [sortOpen, setSortOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectListItem | null>(null);
  const sortRef = useRef<HTMLButtonElement>(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const my = ++seq.current;
    try {
      const res = await projectApi.list({ limit: 100 });
      if (my !== seq.current) return;
      setProjects(res.projects);
      setError(null);
    } catch (err) {
      if (my === seq.current) setError(errText(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const list = projects ?? [];
    return {
      all: list.length,
      active: list.filter((p) => p.status === 'active').length,
      archived: list.filter((p) => p.status === 'archived').length,
    };
  }, [projects]);

  const visible = useMemo(() => {
    const list = (projects ?? []).filter((p) => filter === 'all' || p.status === filter);
    return [...list].sort((a, b) => {
      if (sort === 'updated') return b.updatedAt - a.updatedAt;
      if (sort === 'created') return b.createdAt - a.createdAt;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [projects, filter, sort]);

  // 同名同校项目：压测或重复建项会留下无法区分的成对项目（feature-test 问题 4/6）。
  // 只提示、不代用户合并或删除。
  const duplicateGroups = useMemo(() => {
    const groups = new Map<string, ProjectListItem[]>();
    for (const p of visible.filter((x) => x.status === 'active')) {
      const key = `${p.name.trim()}::${(p.school ?? '').trim()}`;
      groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    return [...groups.values()].filter((g) => g.length > 1);
  }, [visible]);
  const duplicateIds = useMemo(() => new Set(duplicateGroups.flat().map((p) => p.projectId)), [duplicateGroups]);

  const sortLabel = SORTS.find((s) => s.value === sort)?.label ?? '最近更新';

  const updateProject = useCallback((project: Project) => {
    setProjects((list) =>
      list
        ? list.map((x) =>
            x.projectId === project.projectId ? { ...x, ...project, materialCounts: x.materialCounts } : x,
          )
        : list,
    );
  }, []);

  const archive = async (project: ProjectListItem) => {
    try {
      const res = await projectApi.archive(project.projectId);
      updateProject(res.project);
      toast(`已归档「${res.project.name}」`, {
        tone: 'info',
        action: {
          label: '撤销',
          run: () => {
            void projectApi
              .unarchive(project.projectId)
              .then((r) => {
                updateProject(r.project);
                toast('已恢复项目');
              })
              .catch((err) => toast(errText(err), { tone: 'error' }));
          },
        },
      });
    } catch (err) {
      toast(errText(err), { tone: 'error' });
    }
  };

  const unarchive = async (project: ProjectListItem) => {
    try {
      const res = await projectApi.unarchive(project.projectId);
      updateProject(res.project);
      toast(`已恢复「${res.project.name}」`);
    } catch (err) {
      toast(errText(err), { tone: 'error' });
    }
  };

  const duplicate = async (project: ProjectListItem) => {
    try {
      const res = await projectApi.duplicate(project.projectId);
      const materialCounts: MaterialCounts = {
        total: res.materials.length,
        pending: res.materials.length,
        generating: 0,
        done: 0,
        failed: 0,
      };
      const item: ProjectListItem = { ...res.project, materialCounts };
      setProjects((list) => (list ? [item, ...list] : [item]));
      toast(`已复制为「${res.project.name}」`, {
        action: { label: '打开', run: () => openProject(res.project.projectId) },
      });
    } catch (err) {
      toast(errText(err), { tone: 'error' });
    }
  };

  const onCreated = (project: Project) => {
    setCreateOpen(false);
    toast(`已创建「${project.name}」`, {
      action: { label: '打开', run: () => openProject(project.projectId) },
    });
    void load();
  };

  return (
    <div className="pj-page">
      <header className="pj-head">
        <div>
          <h1>项目空间</h1>
          <p>一次研学活动的全部共享信息 —— 项目资料与已确认的物料清单</p>
        </div>
        <div className="pj-head-actions">
          <button
            ref={sortRef}
            type="button"
            className="pj-sort-btn"
            aria-haspopup="listbox"
            aria-expanded={sortOpen}
            onClick={() => setSortOpen((v) => !v)}
          >
            {sortLabel}
            <ChevronDown size={14} aria-hidden />
          </button>
          <Dropdown
            anchorRef={sortRef}
            open={sortOpen}
            onClose={() => setSortOpen(false)}
            label="排序方式"
            options={SORTS.map((s) => ({ value: s.value, label: s.label, hint: s.hint }))}
            value={sort}
            onSelect={(v) => {
              setSort(v as SortKey);
              setSortOpen(false);
            }}
          />
          <button type="button" className="mini-btn pj-primary" onClick={() => setCreateOpen(true)}>
            <Plus size={15} aria-hidden />
            新建项目
          </button>
        </div>
      </header>

      <ContextHubCards select={select} />

      <div className="pj-toolbar">
        <div className="pj-tabs" role="tablist" aria-label="项目状态">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              className="pj-tab"
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              <b>{counts[f.key]}</b>
            </button>
          ))}
        </div>
        <span className="pj-count">{visible.length} 个项目</span>
      </div>

      {error && !projects ? (
        <div className="pj-error" role="alert">
          <b>项目列表加载失败</b>
          <p>{error}</p>
          <button type="button" className="mini-btn" onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden />
            重试
          </button>
        </div>
      ) : (
        <>
        {duplicateGroups.length > 0 && (
          <div className="pj-dup-banner" role="note">
            有 {duplicateGroups.length} 组同名同校的项目（共 {duplicateGroups.flat().length} 个）：
            {duplicateGroups.map((g) => `「${g[0]!.name}」×${g.length}`).join('、')}。
            它们的策划数据各自独立、互不同步——请确认要保留哪一个，其余的可以归档，避免改错项目。
          </div>
        )}
        <div className="pj-grid">
          <button type="button" className="pj-new" onClick={() => setCreateOpen(true)}>
            <span className="pj-new-plus" aria-hidden>
              <Plus size={20} />
            </span>
            <b>新建项目</b>
            <span>导入方案，自动整理物料清单</span>
          </button>

          {projects === null
            ? Array.from({ length: 3 }, (_, i) => <div className="pj-skel" key={i} aria-hidden />)
            : visible.map((project) => (
                <ProjectCard
                  key={project.projectId}
                  project={project}
                  duplicate={duplicateIds.has(project.projectId)}
                  onOpen={() => openProject(project.projectId)}
                  onArchive={() => void archive(project)}
                  onUnarchive={() => void unarchive(project)}
                  onDuplicate={() => void duplicate(project)}
                  onDelete={() => setDeleteTarget(project)}
                />
              ))}

          {projects !== null && visible.length === 0 && (
            <div className="pj-empty-card">
              <FolderOpen size={22} aria-hidden />
              <b>{filter === 'archived' ? '还没有归档项目' : '还没有项目'}</b>
              <span>
                {filter === 'archived'
                  ? '归档后的项目会出现在这里，随时可以恢复。'
                  : '从「新建项目」开始，粘贴或上传策划方案即可自动填写信息。'}
              </span>
            </div>
          )}
        </div>
        </>
      )}

      {createOpen && (
        <CreateProjectModal onClose={() => { setCreateOpen(false); void load(); }} onCreated={onCreated} />
      )}

      {deleteTarget && <DeleteProjectModal project={deleteTarget} onClose={() => { setDeleteTarget(null); void load(); }} onDeleted={() => {
        setProjects(list => list?.filter(p => p.projectId !== deleteTarget.projectId) ?? null);
        toast(`已删除「${deleteTarget.name}」`);
        setDeleteTarget(null);
        void load();
      }} />}
    </div>
  );
}

/* ---------------------------------------------------------------- card */

function ProjectCard({
  project,
  duplicate,
  onOpen,
  onArchive,
  onUnarchive,
  onDuplicate,
  onDelete,
}: {
  project: ProjectListItem;
  /** 同名同校的另一项目存在：卡片需要给出可区分信息（创建时间/学校/主题）。 */
  duplicate?: boolean;
  onOpen: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const { done, total } = project.materialCounts;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const ringStyle = { '--p': `${pct}%` } as CSSProperties;

  const items: MenuItem[] = [
    { key: 'open', label: '打开项目', icon: <FolderOpen size={15} />, onSelect: onOpen },
    { key: 'copy', label: '复制项目', icon: <Copy size={15} />, divider: true, onSelect: onDuplicate },
    project.status === 'active'
      ? { key: 'archive', label: '归档项目', icon: <Archive size={15} />, onSelect: onArchive }
      : { key: 'unarchive', label: '恢复为进行中', icon: <RotateCcw size={15} />, onSelect: onUnarchive },
  ];
  items.push({
    key: 'delete',
    label: '删除项目',
    icon: <Trash2 size={15} />,
    danger: true,
    divider: true,
    onSelect: onDelete,
  });

  return (
    <article className={`pj-card${project.status === 'archived' ? ' is-archived' : ''}`}>
      <button type="button" className="pj-card-main" onClick={onOpen} aria-label={`打开项目 ${project.name}`}>
        <div className="pj-cover">
          <span className="pj-ring" style={ringStyle} aria-hidden>
            <span className="pj-ring-inner">
              <b>{total}</b>
              <span> 项</span>
            </span>
          </span>
          <span className="pj-cover-label">
            {total === 0 ? '尚无物料' : '已确认物料清单'}
          </span>
        </div>
        <div className="pj-info">
          <div className="pj-title-row">
            <b className="pj-title" title={project.name}>{project.name}</b>
            <span className={`pj-badge ${project.status}`}>
              {project.status === 'active' ? '进行中' : '已归档'}
            </span>
          </div>
          <p className="pj-meta">
            <span>物料 {total} 项</span>
            <i className="pj-sep" aria-hidden />
            <span>更新于 {relTime(project.updatedAt)}</span>
            {duplicate && (
              <>
                <i className="pj-sep" aria-hidden />
                <span title={project.projectId}>创建于 {fmtDate(project.createdAt)}</span>
              </>
            )}
          </p>
          {duplicate && (
            <p className="pj-meta pj-dup-hint">
              {[project.school, project.theme].filter(Boolean).join(' · ') || '同名项目'}
              {' · 注意区分'}
            </p>
          )}
        </div>
      </button>

      <button
        type="button"
        className="pj-del"
        aria-label={`删除项目 ${project.name}`}
        title="删除项目"
        onClick={(e) => { e.stopPropagation(); onDelete(); }}
      >
        <Trash2 size={15} aria-hidden />
      </button>

      <button
        ref={moreRef}
        type="button"
        className="pj-more"
        aria-label={`${project.name} 更多操作`}
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((m) => !m)}
      >
        <IconDots />
      </button>
      <Menu anchorRef={moreRef} open={menu} onClose={() => setMenu(false)} label="项目操作" items={items} />
    </article>
  );
}

/* ---------------------------------------------------------------- detail */

function ProjectDetail({ id, openChat }: { id: string; openChat: OpenChat }) {
  const [data, setData] = useState<{ project: Project; materials: ProjectMaterial[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [deskReady, setDeskReady] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    void deskEnabled(controller.signal).then((ok) => { if (!controller.signal.aborted) setDeskReady(ok); });
    return () => controller.abort();
  }, []);

  const load = useCallback(
    async (silent = false) => {
      const my = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const res = await projectApi.get(id);
        if (my !== seq.current) return;
        setData(res);
        setError(null);
      } catch (err) {
        if (my === seq.current) setError(errText(err));
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const archived = data?.project.status === 'archived';

  const setStatus = async (archivedNext: boolean) => {
    setBusy('status');
    try {
      const res = archivedNext ? await projectApi.archive(id) : await projectApi.unarchive(id);
      setData((d) => (d ? { ...d, project: res.project } : d));
      toast(archivedNext ? '项目已归档，数据仍可查看' : '项目已恢复');
    } catch (err) {
      toast(errText(err), { tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const duplicate = async () => {
    setBusy('duplicate');
    try {
      const res = await projectApi.duplicate(id);
      toast(`已复制为「${res.project.name}」`, {
        action: { label: '打开', run: () => openProject(res.project.projectId) },
      });
    } catch (err) {
      toast(errText(err), { tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="pj-detail">
        <button type="button" className="pj-back" onClick={closeProject}>
          <ArrowLeft size={15} aria-hidden />
          项目空间
        </button>
        <div className="pj-detail-skel" aria-hidden />
        <div className="pj-detail-skel short" aria-hidden />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="pj-detail">
        <button type="button" className="pj-back" onClick={closeProject}>
          <ArrowLeft size={15} aria-hidden />
          项目空间
        </button>
        <div className="pj-error" role="alert">
          <b>项目加载失败</b>
          <p>{error}</p>
          <div className="pj-error-actions">
            <button type="button" className="mini-btn" onClick={() => void load()}>
              <RefreshCw size={14} aria-hidden />
              重试
            </button>
            <button type="button" className="mini-btn" onClick={closeProject}>
              返回列表
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!data) return null;
  const { project, materials } = data;

  return (
    <div className="pj-detail">
      <button type="button" className="pj-back" onClick={closeProject}>
        <ArrowLeft size={15} aria-hidden />
        项目空间
      </button>

      <div className="pj-detail-head">
        <div className="pj-detail-title">
          <h1>{project.name}</h1>
          <div className="pj-detail-sub">
            <span className={`pj-badge ${project.status}`}>
              {project.status === 'active' ? '进行中' : '已归档'}
            </span>
            <span>创建于 {fmtDate(project.createdAt)}</span>
            <i className="pj-sep" aria-hidden />
            <span>更新于 {relTime(project.updatedAt)}</span>
          </div>
        </div>
        <div className="pj-detail-actions">
          {project.status === 'active' && <button type="button" className="mini-btn" onClick={() => setEditing(true)}>编辑项目资料</button>}
          {editing && <CreateProjectModal key={id} initial={project} onClose={() => setEditing(false)} onCreated={() => {
            setEditing(false);
            void load(true);
          }} />}
          {deskReady && project.status === 'active' && <button type="button" className="mini-btn pj-primary" onClick={() => openDesk(id)}>去设计物料</button>}
          <button type="button" className="mini-btn" disabled={busy !== null} onClick={async () => {
            setBusy('chat');
            try { await openChat(id, project.name); }
            catch (err) { toast(errText(err)); }
            finally { setBusy(null); }
          }}>打开项目对话</button>
          <button type="button" className="mini-btn" disabled={busy !== null} onClick={() => void duplicate()}>
            <Copy size={14} aria-hidden />
            复制
          </button>
          <button
            type="button"
            className="mini-btn"
            disabled={busy !== null}
            onClick={() => void setStatus(project.status === 'active')}
          >
            {project.status === 'active' ? <Archive size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
            {project.status === 'active' ? '归档' : '恢复'}
          </button>
        </div>
      </div>

      {archived && (
        <div className="pj-archived-note">
          项目已归档：物料与数据仍可查看，恢复后才能继续编辑。
        </div>
      )}

      <div className="pj-facts">
        <Fact label="学校" value={project.school} />
        {project.brandColor && <Fact label="品牌色" value={project.brandColor} />}
        {project.logoUploadId && <span className="pj-fact">已上传标志</span>}
        {typeof project.extra?.projectNote === 'string' && !!project.extra.projectNote && <Fact label="备注" value={project.extra.projectNote} />}
        <Fact label="主题" value={project.theme} />
        <Fact label="活动日期" value={project.activityDate} />
        <Fact label="地点" value={project.location} />
        <Fact label="对象" value={project.audience} />
        <Fact label="人数" value={project.headcount != null ? `${project.headcount} 人` : null} />
        {project.courses.length > 0 ? (
          project.courses.map((c) => (
            <span className="pj-fact" key={c}>
              课程 · {c}
            </span>
          ))
        ) : (
          <span className="pj-fact empty">课程未填写</span>
        )}
      </div>

      <div className="pj-summary">
        <Stat label="物料种类" value={materials.length} />
        <Stat label="计划总份数" value={materials.reduce((sum, row) => sum + row.quantity, 0)} />
      </div>

      <section className="pj-table-wrap" aria-label="物料清单">
        <table className="pj-table">
          <thead>
            <tr>
              <th>物料</th>
              <th>数量</th>
              <th>状态</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            {materials.map((row) => (
              <MaterialRow key={row.id} row={row} />
            ))}
          </tbody>
        </table>
        {materials.length === 0 && (
          <div className="pj-table-empty">
            <FileText size={22} aria-hidden />
            <b>还没有物料行</b>
            <span>物料清单来自导入方案时的建议，或在 Agent 工作区确认后写入。新建项目时可勾选写入建议物料。</span>
          </div>
        )}
      </section>

    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  if (!value) return <span className="pj-fact empty">{label}未填写</span>;
  return (
    <span className="pj-fact">
      {label} · {value}
    </span>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'done' | 'run' | 'fail' }) {
  return (
    <div className={`pj-stat${tone ? ` tone-${tone}` : ''}`}>
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

function MaterialRow({ row }: { row: ProjectMaterial }) {
  const receipt = row.specs.acceptance as { by?: string; assetId?: string; at?: number; acceptedWarnings?: boolean; reviewKey?: string } | undefined;
  const accepted = row.status === 'done' && row.assetId && receipt?.by === 'user' && receipt.assetId === row.assetId
    && typeof receipt.at === 'number' && typeof receipt.reviewKey === 'string';
  const status = row.status !== 'done' ? MATERIAL_STATUS_LABEL[row.status] : accepted ? '已验收' : '历史归档';
  const note = row.status !== 'done' ? '在素材中心核对成品并验收' : !accepted ? '无人工验收记录'
    : receipt?.acceptedWarnings ? '已接受自检风险' : '用户已确认成品';
  const override = typeof row.specs.titleOverride === 'string' && row.specs.titleOverride.trim()
    ? row.specs.titleOverride
    : null;
  return (
    <tr>
      <td>
        <div className="pj-mat-name">
          <b>{materialName(row.materialId)}</b>
          <span>{override ?? '由 Agent 用 image-gen 生成'}</span>
        </div>
      </td>
      <td className="pj-num">×{row.quantity}</td>
      <td>
        <span className={`pj-status st-${row.status}`}>{status}</span>
      </td>
      <td>
        <span className="pj-thumb-empty">{note}</span>
      </td>
    </tr>
  );
}

/* ---------------------------------------------------------------- create */

interface DraftFields {
  school: string;
  theme: string;
  activityDate: string;
  location: string;
  audience: string;
  headcount: string;
  courses: string;
}

const EMPTY_FIELDS: DraftFields = {
  school: '',
  theme: '',
  activityDate: '',
  location: '',
  audience: '',
  headcount: '',
  courses: '',
};

function FormField({
  id,
  label,
  confidence,
  children,
}: {
  id: string;
  label: string;
  confidence?: PlanConfidence;
  children: ReactNode;
}) {
  return (
    <div className="pj-field">
      <label htmlFor={id}>
        {label}
        {confidence && <span className={`pj-conf ${confidence}`}>{CONFIDENCE_LABEL[confidence]}</span>}
      </label>
      {children}
    </div>
  );
}

export const PROJECTS_CHANGED = 'study:projects-changed';

export function DeleteProjectModal({ project, onClose, onDeleted }: {
  project: Pick<Project, 'projectId' | 'name'> & Partial<Pick<Project, 'school' | 'activityDate'>>;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const confirm = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setDeleting(true);
    try {
      const result = await projectApi.delete(project.projectId);
      if (!result.ok || result.deleted !== project.projectId) throw new Error('未能确认删除结果，请刷新项目列表。');
    } catch (err) {
      const unknown = !(err instanceof ApiError) || err.status >= 500 || err.status === 404;
      setUncertain(unknown);
      setError(unknown ? '无法确认删除结果，请先返回列表核对。' : errText(err));
      setDeleting(false);
      submitting.current = false;
      return;
    }
    window.dispatchEvent(new Event(PROJECTS_CHANGED));
    onDeleted();
  };
  return <Modal open title="删除项目" width={450} onClose={() => { if (!submitting.current) onClose(); }}>
    <div className="pj-confirm">
      <div style={{ overflowWrap: 'anywhere' }}>
        <b>{project.name}</b>
        <p className="pj-confirm-note">{[project.school, project.activityDate, `编号末六位 ${project.projectId.slice(-6)}`].filter(Boolean).join(' · ')}</p>
      </div>
      <p className="pj-confirm-note">项目资料、物料清单、策划内容及历史版本、视觉规范和主视觉关联将一并删除，<strong>无法撤销</strong>。已有对话和素材中心的文件会保留。</p>
      {error && <div role="alert" className="pj-field-error">{error}</div>}
      <div className="pj-confirm-actions">
        <button type="button" className="mini-btn" data-autofocus onClick={onClose} disabled={deleting}>{uncertain ? '返回列表' : '取消'}</button>
        <button type="button" className="mini-btn pj-danger" onClick={() => void confirm()} disabled={deleting || uncertain}>
          {deleting ? '删除中…' : '确认删除'}
        </button>
      </div>
    </div>
  </Modal>;
}

export function CreateProjectModal({
  initial,
  onClose,
  onCreated,
}: {
  onClose: () => void;
  initial?: Project;
  onCreated: (project: Project) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [brand, setBrand] = useState(initial?.brandColor ?? '');
  const [mark, setMark] = useState<File | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const originalNote = typeof initial?.extra?.projectNote === 'string' ? initial.extra.projectNote : '';
  const [projectNote, setProjectNote] = useState(originalNote);
  const [nameDirty, setNameDirty] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [planMode, setPlanMode] = useState<'text' | 'file'>('text');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<PlanParseResult | null>(null);
  const [showFields, setShowFields] = useState(!!initial);
  const [withSuggestions, setWithSuggestions] = useState(true);
  const [creating, setCreating] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const submitting = useRef(false);
  const [fields, setFields] = useState<DraftFields>(initial ? {
    school: initial.school ?? '', theme: initial.theme ?? '', activityDate: initial.activityDate ?? '',
    location: initial.location ?? '', audience: initial.audience ?? '', headcount: String(initial.headcount ?? ''),
    courses: initial.courses.join('、'),
  } : EMPTY_FIELDS);
  const fileRef = useRef<HTMLInputElement>(null);

  const [parseAvailable, setParseAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    if (initial) { setParseAvailable(false); return; }
    void planApi.parseStatus().then(({available}) => {
      if (!active) return;
      setParseAvailable(available);
      if (!available) setShowFields(true);
    }, () => { if (active) setParseAvailable(true); });
    return () => { active = false; };
  }, []);

  const suggestions = parsed?.parsed.suggestedMaterials ?? [];

  const applyParse = (res: PlanParseResult) => {
    setParsed(res);
    setParseError(null);
    setShowFields(true);
    const p = res.parsed;
    if (!name.trim() && p.name) {
      setName(p.name.slice(0, 60));
      setNameDirty(false);
    }
    setFields({
      school: p.school ?? '',
      theme: p.theme ?? '',
      activityDate: p.activityDate ?? '',
      location: p.location ?? '',
      audience: p.audience ?? '',
      headcount: p.headcount != null ? String(p.headcount) : '',
      courses: p.courses.join('、'),
    });
    setWithSuggestions(p.suggestedMaterials.length > 0);
  };

  const parse = async () => {
    if (planMode === 'text' && !text.trim()) {
      toast('请先粘贴方案文本', { tone: 'error' });
      return;
    }
    if (planMode === 'file' && !file) {
      toast('请先选择方案文件', { tone: 'error' });
      return;
    }
    setParsing(true);
    setParseError(null);
    try {
      const res = planMode === 'text' ? await planApi.parseText(text) : await planApi.parseFile(file!);
      applyParse(res);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'parse_not_configured') setParseAvailable(false);
      // Parse failures never block the flow — manual fields stay available.
      setParseError(`${errText(err)}。你仍可手动填写项目信息。`);
      setShowFields(true);
    } finally {
      setParsing(false);
    }
  };

  const pickFile = (f: File | null) => {
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) {
      toast('方案文件不能超过 10MB', { tone: 'error' });
      return;
    }
    setFile(f);
  };

  const submit = async () => {
    if (submitting.current || parsing || uncertain) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError('请填写项目名称');
      document.getElementById('pj-name')?.focus();
      return;
    }
    setNameError(null);
    const headcount = fields.headcount.trim() ? Number(fields.headcount) : null;
    if (headcount !== null && (!Number.isInteger(headcount) || headcount < 1 || headcount > 100000)) {
      toast('人数需为 1–100000 的整数', { tone: 'error' });
      return;
    }
    const courses = fields.courses
      .split(/[,，、;；\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);
    if (brand.trim() && !/^#[a-fA-F0-9]{6}$/.test(brand.trim())) {
      toast('品牌色请填写 6 位色值，例如 #215342', { tone: 'error' });
      return;
    }
    const payload: CreateProjectInput = {
      brandColor: brand.trim() || null,
      ...(originalNote !== projectNote ? { extra: { ...initial?.extra, projectNote: projectNote.trim() } } : {}),
      name: trimmed,
      school: fields.school.trim() || null,
      theme: fields.theme.trim() || null,
      activityDate: fields.activityDate.trim() || null,
      location: fields.location.trim() || null,
      audience: fields.audience.trim() || null,
      headcount,
      courses,
    };

    submitting.current = true;
    setCreating(true);
    try {
      if (initial) {
        const latest = await projectApi.get(initial.projectId);
        if (latest.project.updatedAt !== initial.updatedAt) {
          toast('项目资料已在别处修改，请重新打开核对后保存。', { tone: 'error' });
          submitting.current = false;
          return;
        }
      }
      if (mark) {
        const form = new FormData();
        form.set('file', mark);
        const result = await request<{ uploadId: string }>('/api/uploads', { method: 'POST', body: form });
        payload.logoUploadId = result.uploadId;
      } else if (removeLogo) payload.logoUploadId = null;
      const { project } = initial
        ? await projectApi.patch(initial.projectId, payload)
        : await projectApi.create(payload);
      if (withSuggestions && suggestions.length > 0) {
        const rows = suggestions.slice(0, 20).map((s) => ({
          materialId: s.materialId,
          quantity: Math.min(10000, Math.max(1, Math.round(s.quantity))),
          specs: {},
        }));
        try {
          await projectApi.addMaterials(project.projectId, rows);
        } catch (err) {
          toast(`项目已创建，但建议物料未写入：${errText(err)}`, { tone: 'error' });
        }
      }
      window.dispatchEvent(new Event(PROJECTS_CHANGED));
      onCreated(project);
    } catch (err) {
      submitting.current = false;
      const unknown = !(err instanceof ApiError) || err.status >= 500;
      setUncertain(unknown);
      setNameError(unknown ? '无法确认保存结果，请先返回列表核对。' : errText(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => { if (!submitting.current) onClose(); }}
      title={initial ? '编辑项目资料' : '新建项目'}
      subtitle={initial ? '修改项目资料后，已生成的物料保持原样。' : inkEnabled ? '只需填写项目名称，其余资料可在立项后补充。' : '填写项目名称即可创建。'}
      width={680}
    >
      <div className="pj-form" data-project-brief={inkEnabled || undefined}>
        <FormField
          id="pj-name"
          label="项目名称"
          confidence={parsed && !nameDirty ? parsed.confidence.name : undefined}
        >
          <input
            id="pj-name"
            aria-required="true"
            className="pj-input"
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
            }}
            maxLength={60}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameDirty(true);
              if (nameError && e.target.value.trim()) setNameError(null);
            }}
            placeholder="例如：湿地观鸟自然探索研学营"
            aria-invalid={nameError ? true : undefined}
            data-autofocus
          />
          {nameError && <div className="pj-field-error" role="alert">{nameError}</div>}
        </FormField>

        {!initial && parseAvailable === false && <p className="pj-import-status" role="status">自动解析暂不可用，请手动填写。</p>}
        {parseAvailable === false && text && <FormField id="pj-plan-source" label="原方案（请在创建前复制留档）">
          <textarea id="pj-plan-source" readOnly value={text} onFocus={event => event.currentTarget.select()} />
        </FormField>}
        <div className="pj-plan-box" hidden={parseAvailable === false} style={parseAvailable === false ? { display: 'none' } : undefined}>
          <div className="pj-plan-head">
            <span className="pj-plan-title">
              <FileText size={15} aria-hidden />
              从策划方案导入
            </span>
            <div className="pj-plan-tabs" role="tablist" aria-label="方案输入方式">
              <button
                type="button"
                role="tab"
                aria-selected={planMode === 'text'}
                className={`pj-plan-tab${planMode === 'text' ? ' on' : ''}`}
                onClick={() => setPlanMode('text')}
              >
                粘贴文本
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={planMode === 'file'}
                className={`pj-plan-tab${planMode === 'file' ? ' on' : ''}`}
                onClick={() => setPlanMode('file')}
              >
                上传文件
              </button>
            </div>
          </div>

          {planMode === 'text' ? (
            <textarea
              className="pj-input pj-textarea"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="粘贴活动方案全文（≤20000 字）…"
              aria-label="方案文本"
            />
          ) : (
            <div className="pj-file">
              <button type="button" className="mini-btn" onClick={() => fileRef.current?.click()}>
                <Upload size={14} aria-hidden />
                选择文件
              </button>
              <span className={`pj-file-name${file ? ' has-file' : ''}`}>
                {file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB` : '支持 .docx / .pdf / .txt / .md，≤10MB'}
              </span>
              <input
                ref={fileRef}
                type="file"
                accept=".docx,.pdf,.txt,.md"
                hidden
                onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
              />
            </div>
          )}

          <div className="pj-parse-row">
            <span className="pj-parse-hint">解析只提取项目信息，不生成图片、不计费</span>
            <button type="button" className="mini-btn" onClick={() => void parse()} disabled={parsing || parseAvailable !== true}>
              {parsing ? (
                <>
                  <Loader2 size={14} className="pj-spin" aria-hidden />
                  解析中…
                </>
              ) : (
                '解析方案'
              )}
            </button>
          </div>

          {parseError && <div className="pj-alert error">{parseError}</div>}

          {parsed && (
            <div className="pj-parsed">
              {parsed.partialText && (
                <div className="pj-alert">文本提取不完整（可能是扫描件或复杂 PDF），请核对解析结果。</div>
              )}
              {parsed.textTruncated && (
                <div className="pj-alert">方案超过 20000 字，仅解析了前 20000 字。</div>
              )}
              <div className="pj-raw">读取到：{parsed.rawExcerpt}</div>
              {suggestions.length > 0 && (
                <>
                  <div className="pj-suggest">
                    {suggestions.map((s, i) => (
                      <span className="pj-suggest-chip" key={`${s.materialId}-${i}`} title={s.reason}>
                        {materialName(s.materialId)} ×{s.quantity}
                      </span>
                    ))}
                  </div>
                  <label className="pj-check">
                    <input
                      type="checkbox"
                      checked={withSuggestions}
                      onChange={(e) => setWithSuggestions(e.target.checked)}
                    />
                    创建项目时写入这 {suggestions.length} 个建议物料
                  </label>
                </>
              )}
            </div>
          )}
        </div>

        <button type="button" className="pj-more-toggle" aria-expanded={showFields} onClick={() => setShowFields((v) => !v)}>
          {inkEnabled ? '活动信息（选填）' : showFields ? '收起项目信息' : '手动填写项目信息（学校 / 主题 / 日期…）'}
        </button>

        {showFields && (
          <>
            <div className="pj-field-row">
              <FormField id="pj-school" label="学校 / 机构" confidence={parsed?.confidence.school}>
                <input
                  id="pj-school"
                  className="pj-input"
                  maxLength={80}
                  value={fields.school}
                  onChange={(e) => setFields((f) => ({ ...f, school: e.target.value }))}
                  placeholder="阳光实验小学"
                />
              </FormField>
              <FormField id="pj-theme" label="活动主题" confidence={parsed?.confidence.theme}>
                <input
                  id="pj-theme"
                  className="pj-input"
                  maxLength={80}
                  value={fields.theme}
                  onChange={(e) => setFields((f) => ({ ...f, theme: e.target.value }))}
                  placeholder="湿地生态与候鸟观察"
                />
              </FormField>
              <FormField id="pj-date" label="活动日期" confidence={parsed?.confidence.activityDate}>
                <input
                  id="pj-date"
                  className="pj-input"
                  maxLength={40}
                  value={fields.activityDate}
                  onChange={(e) => setFields((f) => ({ ...f, activityDate: e.target.value }))}
                  placeholder="2026年4月12日"
                />
              </FormField>
              <FormField id="pj-location" label="活动地点" confidence={parsed?.confidence.location}>
                <input
                  id="pj-location"
                  className="pj-input"
                  maxLength={100}
                  value={fields.location}
                  onChange={(e) => setFields((f) => ({ ...f, location: e.target.value }))}
                  placeholder="崇明东滩湿地公园"
                />
              </FormField>
              <FormField id="pj-audience" label="参与对象" confidence={parsed?.confidence.audience}>
                <input
                  id="pj-audience"
                  className="pj-input"
                  maxLength={60}
                  value={fields.audience}
                  onChange={(e) => setFields((f) => ({ ...f, audience: e.target.value }))}
                  placeholder="小学四年级"
                />
              </FormField>
              <FormField id="pj-headcount" label="人数" confidence={parsed?.confidence.headcount}>
                <input
                  id="pj-headcount"
                  className="pj-input"
                  type="number"
                  min={1}
                  max={100000}
                  value={fields.headcount}
                  onChange={(e) => setFields((f) => ({ ...f, headcount: e.target.value }))}
                  placeholder="120"
                />
              </FormField>
            </div>
            <FormField id="pj-courses" label="课程（用顿号分隔，最多 20 项）" confidence={parsed?.confidence.courses}>
              <input
                id="pj-courses"
                className="pj-input"
                value={fields.courses}
                onChange={(e) => setFields((f) => ({ ...f, courses: e.target.value }))}
                placeholder="湿地生态导览、候鸟望远镜观察、自然笔记创作"
              />
            </FormField>
            {inkEnabled && <h4 className="pj-subsection">项目标识与备注</h4>}
            <div className="pj-brand-fields">
              <FormField id="pj-brand" label="品牌色">
                {inkEnabled && <input className="pj-color" type="color" aria-label="选择品牌色" value={/^#[0-9a-f]{6}$/i.test(brand)?brand:'#215342'} onChange={e=>setBrand(e.target.value)}/>}
                <input className="pj-input" id="pj-brand" value={brand} maxLength={7} placeholder="#215342" onChange={e=>setBrand(e.target.value)} />
              </FormField>
              <FormField id="pj-logo" label={initial?.logoUploadId ? '更换校徽或机构标志' : '校徽或机构标志'}>
                <input className="pj-input" type="file" id="pj-logo" accept="image/jpeg,image/png" onChange={e=>{
                  const f=e.target.files?.[0];
                  if(f && (!['image/jpeg','image/png'].includes(f.type)|| f.size>31*1024*1024)) {
                    toast('请选择不超过 31 MB 的 PNG 或 JPEG 图片', {tone:'error'});
                    e.target.value=''; setMark(null); return;
                  }
                  setMark(f??null); if(f) setRemoveLogo(false);
                }}/>
              </FormField>
            </div>
            {initial?.logoUploadId && !mark && <label><input type="checkbox" checked={removeLogo} onChange={e=>setRemoveLogo(e.target.checked)} /> 移除当前标志</label>}
            <FormField id="pj-note" label="项目备注">
              <textarea className="pj-input" id="pj-note" maxLength={500} rows={2} value={projectNote} onChange={e=>setProjectNote(e.target.value)} />
            </FormField>
          </>
        )}
      </div>

      <div className="pj-modal-foot">
        <span className="pj-foot-note">
          {initial ? '' : withSuggestions && suggestions.length > 0
            ? `将同时创建 ${suggestions.length} 个物料行`
            : inkEnabled ? '创建后可继续策划或设计物料' : '创建后可在项目详情中投产物料'}
        </span>
        <div className="pj-foot-actions">
          <button type="button" className="mini-btn" onClick={onClose} disabled={creating}>
            取消
          </button>
          <button
            type="button"
            className="mini-btn pj-primary"
            onClick={() => void submit()}
            disabled={creating || parsing || uncertain}
          >
            {creating ? <Loader2 size={14} className="pj-spin" aria-hidden /> : <Plus size={14} aria-hidden />}
            {creating ? '保存中…' : initial ? '保存修改' : '创建项目'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
