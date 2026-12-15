import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Download,
  FileText,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  Image as ImageIcon,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Share2,
  Tags,
  Trash2,
  Upload,
  UserRound,
  UserRoundX,
  UsersRound,
  X,
} from 'lucide-react';
import { ApiError, fileUrl } from './api.ts';
import { MaterialReview } from '../studio/MaterialReview.tsx';
import { collabApi, decorateAssets, USE_FIXTURE } from '../collab/apiClient.ts';
import type { Workspace } from '../collab/types.ts';
import {
  createFolder,
  deleteFolder,
  listAssets,
  listFolders,
  purgeAsset,
  restoreAsset,
  trashAsset,
  updateAsset,
  updateFolder,
  uploadAsset,
} from './api-assets.ts';
import type { Asset, Folder } from './api-assets.ts';
import { Modal as GlassModal, toast } from './kit.tsx';

const ACCEPT = 'image/png,image/jpeg';
const MAX_BYTES = 32 * 1024 * 1024;
const SKELETONS = Array.from({ length: 8 }, (_, i) => i);

type View = 'library' | 'trash';
type TypeFilter = 'all' | 'png' | 'jpeg' | 'doc';
type UploadStatus = 'queued' | 'uploading' | 'done' | 'error';
type ConfirmState = { kind: 'purge'; ids: string[] } | { kind: 'folder-delete'; folder: Folder };

interface UploadItem {
  key: string;
  file: File;
  preview: string;
  progress: number;
  status: UploadStatus;
  error?: string;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function parseTags(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，、\s]+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function hasFiles(e: ReactDragEvent<HTMLElement>): boolean {
  const types = e.dataTransfer?.types;
  return !!types && Array.from(types).includes('Files');
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return '操作失败，请稍后重试';
}

/** 素材中心 — asset library with folders, tags, search, upload and a VEED-style selection bar. */
export function AssetsPage({ select }: { select?: (id: string | null) => void } = {}) {
  const [view, setView] = useState<View>('library');
  const [folderSel, setFolderSel] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [review, setReview] = useState<Asset | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [folders, setFolders] = useState<Folder[]>([]);
  const [libraryInv, setLibraryInv] = useState<Asset[]>([]);
  const [trashInv, setTrashInv] = useState<Asset[]>([]);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const [uploadFolder, setUploadFolder] = useState('');
  const [uploadTags, setUploadTags] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadDrag, setUploadDrag] = useState(false);
  const [pageDrag, setPageDrag] = useState(false);
  const dragDepth = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadSeq = useRef(0);
  const itemsRef = useRef<UploadItem[]>([]);
  itemsRef.current = uploadItems;

  const [tagModal, setTagModal] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [moveModal, setMoveModal] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  /* P15 团队共享：可写团队空间、共享确认层、正在提交的素材 */
  const [teams, setTeams] = useState<Workspace[]>([]);
  const [shareTarget, setShareTarget] = useState<Asset | null>(null);
  const [shareTeamId, setShareTeamId] = useState<string>('');
  const [sharing, setSharing] = useState(false);
  const [demoShared, setDemoShared] = useState<Set<string>>(new Set());

  const listEpoch = useRef(0);

  /* ---------- data loading ---------- */

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 260);
    return () => window.clearTimeout(t);
  }, [query]);

  const loadList = useCallback(async () => {
    const epoch = ++listEpoch.current;
    setLoading(true);
    setError('');
    try {
      const res = await listAssets({
        ...(folderSel === 'all' ? {} : { folderId: folderSel === 'root' ? null : folderSel }),
        ...(tagFilter ? { tag: tagFilter } : {}),
        ...(debouncedQuery ? { q: debouncedQuery } : {}),
        trashed: view === 'trash',
      });
      if (listEpoch.current !== epoch) return;
      // P15：真实模式原样返回（后端已带 workspaceId）；fixture 模式给部分素材
      // 打上团队归属，让「个人/团队」徽标与共享交互在没有后端时可见。
      const decorated = view === 'library' ? decorateAssets(res.assets) : { assets: res.assets, demoIds: new Set<string>() };
      setAssets(decorated.assets);
      if (decorated.demoIds.size) {
        setDemoShared((prev) => {
          const next = new Set(prev);
          for (const id of decorated.demoIds) next.add(id);
          return next;
        });
      }
      setTotal(res.total);
    } catch (err) {
      if (listEpoch.current !== epoch) return;
      setError(errorMessage(err));
      setAssets([]);
      setTotal(0);
    } finally {
      if (listEpoch.current === epoch) setLoading(false);
    }
  }, [folderSel, tagFilter, debouncedQuery, view]);

  const loadMeta = useCallback(async () => {
    try {
      const [library, folderRes, trash] = await Promise.all([
        listAssets({}),
        listFolders(),
        listAssets({ trashed: true }),
      ]);
      setLibraryInv(library.assets);
      setFolders(folderRes.folders);
      setTrashInv(trash.assets);
    } catch {
      /* keep the previous snapshot; the main list surfaces the error */
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  // P15：可写的团队空间（共享目标）。失败时静默降级为「没有团队空间」。
  useEffect(() => {
    let alive = true;
    collabApi.listWorkspaces()
      .then((list) => {
        if (!alive) return;
        const writable = list.filter((w) => w.kind === 'team' && w.permissions.canWrite);
        setTeams(writable);
        setShareTeamId((prev) => (prev && writable.some((w) => w.id === prev) ? prev : writable[0]?.id ?? ''));
      })
      .catch(() => { if (alive) setTeams([]); });
    return () => { alive = false; };
  }, []);

  // Keep the selection limited to cards that are currently on screen.
  useEffect(() => {
    setSelection((prev) => {
      if (!prev.size) return prev;
      const ids = new Set(assets.map((a) => a.id));
      const next = new Set<string>();
      prev.forEach((id) => {
        if (ids.has(id)) next.add(id);
      });
      return next.size === prev.size ? prev : next;
    });
  }, [assets]);

  // Revoke previews when the page goes away.
  useEffect(
    () => () => {
      itemsRef.current.forEach((item) => URL.revokeObjectURL(item.preview));
    },
    [],
  );

  /* ---------- derived data ---------- */

  const visible = useMemo(
    () => {
      if (typeFilter === 'all') return assets;
      if (typeFilter === 'doc') return assets.filter((a) => a.contentType !== 'image/png' && a.contentType !== 'image/jpeg');
      return assets.filter((a) => a.contentType === `image/${typeFilter}`);
    },
    [assets, typeFilter],
  );

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const asset of libraryInv) {
      for (const tag of asset.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [libraryInv]);

  const inventory = view === 'trash' ? trashInv : libraryInv;
  const folderCounts = useMemo(() => {
    const byFolder = new Map<string, number>();
    let root = 0;
    for (const asset of inventory) {
      if (asset.folderId) byFolder.set(asset.folderId, (byFolder.get(asset.folderId) ?? 0) + 1);
      else root += 1;
    }
    return { byFolder, root, total: inventory.length };
  }, [inventory]);

  const hasFilter =
    folderSel !== 'all' || tagFilter !== null || query.trim() !== '' || typeFilter !== 'all';
  const currentFolderName =
    folderSel !== 'all' && folderSel !== 'root'
      ? (folders.find((f) => f.id === folderSel)?.name ?? '未分类')
      : '未分类';

  const selectedIds = useMemo(() => [...selection], [selection]);
  const selectedAssets = useMemo(
    () => assets.filter((a) => selection.has(a.id)),
    [assets, selection],
  );

  /* ---------- selection ---------- */

  const toggleSelect = (id: string) => {
    setSelection((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const switchView = (next: View) => {
    if (next === view) return;
    setView(next);
    setSelection(new Set());
    setTagFilter(null);
    setQuery('');
  };

  const selectFolder = (next: string) => {
    setFolderSel(next);
    setSelection(new Set());
  };

  /* ---------- upload ---------- */

  const patchUploadItem = (key: string, patch: Partial<UploadItem>) => {
    setUploadItems((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  };

  const addFiles = (files: File[]) => {
    const accepted: UploadItem[] = [];
    for (const file of files) {
      if (!/^image\/(png|jpeg)$/.test(file.type)) {
        toast(`「${file.name}」不是 PNG / JPEG 图片`, { tone: 'error' });
        continue;
      }
      if (!file.size) {
        toast(`「${file.name}」是空文件`, { tone: 'error' });
        continue;
      }
      if (file.size > MAX_BYTES) {
        toast(`「${file.name}」超过 32MB`, { tone: 'error' });
        continue;
      }
      uploadSeq.current += 1;
      accepted.push({
        key: `up-${Date.now()}-${uploadSeq.current}`,
        file,
        preview: URL.createObjectURL(file),
        progress: 0,
        status: 'queued',
      });
    }
    if (accepted.length) setUploadItems((prev) => [...prev, ...accepted]);
  };

  const openUpload = (files: File[] = []) => {
    const target =
      folderSel !== 'all' && folderSel !== 'root' && folders.some((f) => f.id === folderSel)
        ? folderSel
        : '';
    setUploadFolder(target);
    setUploadOpen(true);
    if (files.length) addFiles(files);
  };

  const closeUpload = () => {
    if (uploading) return;
    uploadItems.forEach((item) => URL.revokeObjectURL(item.preview));
    setUploadItems([]);
    setUploadTags('');
    setUploadDrag(false);
    setUploadOpen(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeUploadItem = (key: string) => {
    setUploadItems((list) => {
      const target = list.find((item) => item.key === key);
      if (target) URL.revokeObjectURL(target.preview);
      return list.filter((item) => item.key !== key);
    });
  };

  const runUpload = async () => {
    if (uploading) return;
    const pending = uploadItems.filter((item) => item.status === 'queued' || item.status === 'error');
    if (!pending.length) return;
    const tags = parseTags(uploadTags);
    setUploading(true);
    let uploaded = 0;
    for (const item of pending) {
      patchUploadItem(item.key, { status: 'uploading', progress: 0, error: undefined });
      try {
        await uploadAsset({
          file: item.file,
          folderId: uploadFolder || null,
          tags,
          onProgress: (percent) => patchUploadItem(item.key, { progress: percent }),
        });
        patchUploadItem(item.key, { status: 'done', progress: 100 });
        uploaded += 1;
      } catch (err) {
        patchUploadItem(item.key, {
          status: 'error',
          error: err instanceof DOMException && err.name === 'AbortError' ? '已取消' : errorMessage(err),
        });
      }
    }
    setUploading(false);
    if (uploaded) toast(`已上传 ${uploaded} 个素材`);
    await Promise.all([loadList(), loadMeta()]);
  };

  const pendingUploads = uploadItems.filter(
    (item) => item.status === 'queued' || item.status === 'error',
  ).length;
  const doneUploads = uploadItems.filter((item) => item.status === 'done').length;
  const allUploadsDone = uploadItems.length > 0 && doneUploads === uploadItems.length;

  /* ---------- mutations ---------- */

  const refresh = async () => {
    await Promise.all([loadList(), loadMeta()]);
  };

  const trashMany = async (ids: string[]) => {
    if (!ids.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      await Promise.all(ids.map((id) => trashAsset(id)));
      setSelection(new Set());
      toast(ids.length > 1 ? `${ids.length} 个素材已移入回收站` : '已移入回收站', {
        action: {
          label: '撤销',
          run: () => {
            void (async () => {
              try {
                await Promise.all(ids.map((id) => restoreAsset(id)));
                await refresh();
                toast('已撤销');
              } catch (err) {
                toast(errorMessage(err), { tone: 'error' });
              }
            })();
          },
        },
      });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBulkBusy(false);
      await refresh();
    }
  };

  const restoreMany = async (ids: string[]) => {
    if (!ids.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      await Promise.all(ids.map((id) => restoreAsset(id)));
      setSelection(new Set());
      toast(ids.length > 1 ? `已恢复 ${ids.length} 个素材` : '已恢复素材');
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBulkBusy(false);
      await refresh();
    }
  };

  const purgeMany = async (ids: string[]) => {
    if (!ids.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      await Promise.all(ids.map((id) => purgeAsset(id)));
      setSelection(new Set());
      setConfirm(null);
      toast(ids.length > 1 ? `已彻底删除 ${ids.length} 个素材` : '已彻底删除素材');
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBulkBusy(false);
      await refresh();
    }
  };

  const applyBulkTags = async () => {
    const extra = parseTags(tagInput);
    if (!extra.length) {
      toast('请先输入标签', { tone: 'error' });
      return;
    }
    if (!selectedAssets.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      await Promise.all(
        selectedAssets.map((asset) =>
          updateAsset(asset.id, { tags: [...new Set([...asset.tags, ...extra])] }),
        ),
      );
      setTagModal(false);
      setTagInput('');
      setSelection(new Set());
      toast(selectedAssets.length > 1 ? `已为 ${selectedAssets.length} 个素材添加标签` : '标签已更新');
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBulkBusy(false);
      await refresh();
    }
  };

  const applyMove = async () => {
    if (!selectedIds.length || bulkBusy) return;
    setBulkBusy(true);
    try {
      await Promise.all(
        selectedIds.map((id) => updateAsset(id, { folderId: moveTarget || null })),
      );
      setMoveModal(false);
      setSelection(new Set());
      toast(selectedIds.length > 1 ? `已移动 ${selectedIds.length} 个素材` : '已移动素材');
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBulkBusy(false);
      await refresh();
    }
  };

  /* ---------- folders ---------- */

  const submitNewFolder = async () => {
    const name = newFolderName.trim();
    if (!name) {
      setCreatingFolder(false);
      return;
    }
    try {
      const { folder } = await createFolder(name);
      setCreatingFolder(false);
      setNewFolderName('');
      await loadMeta();
      setFolderSel(folder.id);
      setSelection(new Set());
      toast(`已创建文件夹「${folder.name}」`);
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const submitRename = async (folder: Folder) => {
    const name = renameValue.trim();
    setRenamingId(null);
    if (!name || name === folder.name) return;
    try {
      await updateFolder(folder.id, { name });
      await loadMeta();
      toast('文件夹已重命名');
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    if (confirm.kind === 'purge') {
      await purgeMany(confirm.ids);
      return;
    }
    if (bulkBusy) return;
    setBulkBusy(true);
    try {
      await deleteFolder(confirm.folder.id);
      if (folderSel === confirm.folder.id) setFolderSel('all');
      setConfirm(null);
      await loadMeta();
      toast('文件夹已删除');
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBulkBusy(false);
    }
  };

  /* ---------- keyboard ---------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirm) {
        setConfirm(null);
        return;
      }
      if (tagModal) {
        setTagModal(false);
        return;
      }
      if (moveModal) {
        setMoveModal(false);
        return;
      }
      if (uploadOpen) {
        if (!uploading) closeUpload();
        return;
      }
      if (selection.size) {
        setSelection(new Set());
        return;
      }
      if (query) setQuery('');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /* ---------- drag & drop onto the page ---------- */

  const pageDragEnter = (e: ReactDragEvent<HTMLDivElement>) => {
    if (uploadOpen || !hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setPageDrag(true);
  };
  const pageDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    if (uploadOpen || !hasFiles(e)) return;
    e.preventDefault();
  };
  const pageDragLeave = (e: ReactDragEvent<HTMLDivElement>) => {
    if (uploadOpen || !hasFiles(e)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setPageDrag(false);
  };
  const pageDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    if (uploadOpen) return;
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setPageDrag(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) openUpload(files);
  };

  const uploadDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setUploadDrag(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) addFiles(files);
  };

  /* ---------- P15 团队共享 ---------- */

  const openShare = (asset: Asset) => {
    setShareTarget(asset);
    if (!asset.workspaceId && teams.length > 0) {
      setShareTeamId((prev) => (teams.some((t) => t.id === prev) ? prev : teams[0]!.id));
    }
  };

  const runShare = async () => {
    const target = shareTarget;
    if (!target || sharing) return;
    const unshare = !!target.workspaceId;
    const workspaceId = unshare ? null : (shareTeamId || teams[0]?.id || null);
    if (!unshare && !workspaceId) return;
    setSharing(true);
    try {
      const res = await collabApi.shareAsset(target.id, workspaceId);
      setAssets((prev) => prev.map((a) => (a.id === res.asset.id
        ? { ...a, workspaceId: res.asset.workspaceId ?? null, folderId: res.asset.folderId ?? null }
        : a)));
      setDemoShared((prev) => {
        const next = new Set(prev);
        if (res.asset.workspaceId) next.add(res.asset.id);
        else next.delete(res.asset.id);
        return next;
      });
      const demoNote = USE_FIXTURE ? '（演示模式，仅本地生效）' : '';
      toast(res.asset.workspaceId
        ? `已共享到「${res.sharedTo?.name ?? '团队'}」${demoNote}`
        : `已取消共享，素材回到个人素材库${demoNote}`, { tone: 'success' });
      setShareTarget(null);
      void loadMeta();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setSharing(false);
    }
  };

  /* ---------- render ---------- */

  return (
    <div
      className="as-page"
      onDragEnter={pageDragEnter}
      onDragOver={pageDragOver}
      onDragLeave={pageDragLeave}
      onDrop={pageDrop}
    >
      <header className="as-head">
        <div className="as-head-copy">
          <h1>素材中心</h1>
          <p>集中存放研学设计的图片素材：上传、打标签、归档到文件夹，随时复用。</p>
        </div>
        <button type="button" className="as-upload-btn" onClick={() => openUpload()}>
          <Upload size={16} strokeWidth={2.1} aria-hidden />
          上传素材
        </button>
      </header>

      <div className="as-tabs" role="tablist" aria-label="素材视图">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'library'}
          className={`as-tab${view === 'library' ? ' on' : ''}`}
          onClick={() => switchView('library')}
        >
          <ImageIcon size={15} aria-hidden />
          素材库
          <span className="as-tab-count">{libraryInv.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'trash'}
          className={`as-tab${view === 'trash' ? ' on' : ''}`}
          onClick={() => switchView('trash')}
        >
          <Trash2 size={15} aria-hidden />
          回收站
          <span className="as-tab-count">{trashInv.length}</span>
        </button>
      </div>

      <div className="as-body">
        <aside className="as-rail">
          <div className="as-rail-title">文件夹</div>
          <nav className="as-folders" aria-label="按文件夹过滤">
            <button
              type="button"
              className={`as-folder-btn${folderSel === 'all' ? ' on' : ''}`}
              onClick={() => selectFolder('all')}
            >
              <FolderIcon size={15} aria-hidden />
              <span className="as-folder-name">全部素材</span>
              <span className="as-folder-count">{folderCounts.total}</span>
            </button>
            <button
              type="button"
              className={`as-folder-btn${folderSel === 'root' ? ' on' : ''}`}
              onClick={() => selectFolder('root')}
            >
              <ImageIcon size={15} aria-hidden />
              <span className="as-folder-name">未分类</span>
              <span className="as-folder-count">{folderCounts.root}</span>
            </button>

            {folders.map((folder) => {
              const active = folderSel === folder.id;
              if (renamingId === folder.id) {
                return (
                  <form
                    key={folder.id}
                    className="as-folder-rename"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitRename(folder);
                    }}
                  >
                    <input
                      autoFocus
                      value={renameValue}
                      maxLength={60}
                      aria-label={`重命名 ${folder.name}`}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onBlur={() => setRenamingId(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setRenamingId(null);
                        }
                      }}
                    />
                  </form>
                );
              }
              return (
                <div key={folder.id} className={`as-folder-row${active ? ' on' : ''}`}>
                  <button
                    type="button"
                    className="as-folder-btn"
                    onClick={() => selectFolder(folder.id)}
                    onDoubleClick={() => {
                      setRenamingId(folder.id);
                      setRenameValue(folder.name);
                    }}
                    title="双击重命名"
                  >
                    <FolderIcon size={15} aria-hidden />
                    <span className="as-folder-name">{folder.name}</span>
                    <span className="as-folder-count">{folderCounts.byFolder.get(folder.id) ?? 0}</span>
                  </button>
                  <span className="as-folder-tools">
                    <button
                      type="button"
                      aria-label={`重命名 ${folder.name}`}
                      title="重命名"
                      onClick={() => {
                        setRenamingId(folder.id);
                        setRenameValue(folder.name);
                      }}
                    >
                      <Pencil size={13} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`删除 ${folder.name}`}
                      title="删除文件夹"
                      onClick={() => setConfirm({ kind: 'folder-delete', folder })}
                    >
                      <Trash2 size={13} aria-hidden />
                    </button>
                  </span>
                </div>
              );
            })}
          </nav>

          {creatingFolder ? (
            <form
              className="as-newfolder-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitNewFolder();
              }}
            >
              <input
                autoFocus
                value={newFolderName}
                maxLength={60}
                placeholder="文件夹名称"
                aria-label="新文件夹名称"
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setCreatingFolder(false);
                    setNewFolderName('');
                  }
                }}
              />
              <button type="submit" className="as-newfolder-ok">
                创建
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="as-newfolder"
              onClick={() => {
                setCreatingFolder(true);
                setNewFolderName('');
              }}
            >
              <FolderPlus size={15} aria-hidden />
              新建文件夹
            </button>
          )}
        </aside>

        <section className="as-main">
          <div className="as-toolbar">
            <label className="as-search">
              <Search size={16} aria-hidden />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索文件名或标签…"
                aria-label="搜索素材"
              />
              {query && (
                <button
                  type="button"
                  className="as-search-clear"
                  aria-label="清除搜索"
                  onClick={() => setQuery('')}
                >
                  <X size={13} aria-hidden />
                </button>
              )}
            </label>

            <div className="as-types" role="group" aria-label="按图片类型过滤">
              {(
                [
                  ['all', '全部'],
                  ['png', 'PNG'],
                  ['jpeg', 'JPEG'],
                  ['doc', 'PDF / DOCX'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`as-type${typeFilter === value ? ' on' : ''}`}
                  aria-pressed={typeFilter === value}
                  onClick={() => setTypeFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>

            <span className="as-result-count">
              {loading ? (
                <>
                  <LoaderCircle size={13} className="as-spin" aria-hidden /> 加载中…
                </>
              ) : (
                `${visible.length} 个素材`
              )}
            </span>
          </div>

          {USE_FIXTURE && view === 'library' && (
            <p className="as-demo-note" role="note">
              演示数据：团队徽标与「共享到团队」在本地模拟，未写入服务器。
            </p>
          )}

          {view === 'library' && tags.length > 0 && (
            <div className="as-tagrow">
              <span className="as-tagrow-label">
                <Tags size={14} aria-hidden />
                标签
              </span>
              <button
                type="button"
                className={`as-chip${tagFilter === null ? ' on' : ''}`}
                onClick={() => setTagFilter(null)}
              >
                全部
              </button>
              {tags.map(([tag, count]) => (
                <button
                  key={tag}
                  type="button"
                  className={`as-chip${tagFilter === tag ? ' on' : ''}`}
                  aria-pressed={tagFilter === tag}
                  onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
                >
                  {tag}
                  <span>{count}</span>
                </button>
              ))}
            </div>
          )}

          {error ? (
            <div className="as-state" role="alert">
              <AlertTriangle size={30} aria-hidden />
              <b>素材加载失败</b>
              <span>{error}</span>
              <button type="button" className="mini-btn" onClick={() => void loadList()}>
                重试
              </button>
            </div>
          ) : loading && assets.length === 0 ? (
            <div className="as-grid" aria-hidden>
              {SKELETONS.map((i) => (
                <div key={i} className="as-card as-skel">
                  <div className="as-thumb" />
                  <div className="as-skel-line" />
                  <div className="as-skel-line short" />
                </div>
              ))}
            </div>
          ) : visible.length === 0 ? (
            <div className="as-state">
              {view === 'trash' ? <Trash2 size={30} aria-hidden /> : <ImageIcon size={30} aria-hidden />}
              <b>{view === 'trash' ? '回收站是空的' : hasFilter ? '没有符合条件的素材' : '素材库还是空的'}</b>
              <span>
                {view === 'trash'
                  ? '移入回收站的素材会出现在这里，可以恢复或彻底删除。'
                  : hasFilter
                    ? '换个关键词，或清除筛选条件再看看。'
                    : '上传 PNG / JPEG 图片，开始建立你的研学素材库。'}
              </span>
              {view === 'library' && (
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => {
                    if (hasFilter) {
                      setQuery('');
                      setTagFilter(null);
                      setTypeFilter('all');
                      setFolderSel('all');
                    } else {
                      openUpload();
                    }
                  }}
                >
                  {hasFilter ? '清除筛选' : '上传第一张素材'}
                </button>
              )}
            </div>
          ) : (
            <div className="as-grid">
              {view === 'library' && (
                <button type="button" className="as-upload-card" onClick={() => openUpload()}>
                  <span className="as-upload-plus">
                    <Plus size={22} aria-hidden />
                  </span>
                  <b>上传素材</b>
                  <span>点击或拖拽 PNG / JPEG</span>
                </button>
              )}
              {visible.map((asset) => (
                <AssetCard
                  key={asset.id}
                  asset={asset}
                  selected={selection.has(asset.id)}
                  trashed={view === 'trash'}
                  teamName={teams.find((t) => t.id === asset.workspaceId)?.name ?? '团队空间'}
                  demo={demoShared.has(asset.id)}
                  shareBlocked={asset.workspaceId
                    ? (teams.some((t) => t.id === asset.workspaceId) ? undefined : '当前角色不能取消共享')
                    : (teams.length === 0 ? '还没有可写的团队空间' : undefined)}
                  onReview={setReview}
                  onToggle={toggleSelect}
                  onTrash={(id) => void trashMany([id])}
                  onRestore={(id) => void restoreMany([id])}
                  onShare={openShare}
                />
              ))}
            </div>
          )}

          {!loading && !error && visible.length > 0 && (
            <p className="as-footnote">
              共 {total} 个素材
              {total !== visible.length ? `，当前筛选显示 ${visible.length} 个` : ''}
            </p>
          )}
        </section>
      </div>

      {review?.projectId && review.materialRowId && (
        <MaterialReview projectId={review.projectId} rowId={review.materialRowId} assetId={review.id}
          onClose={() => setReview(null)} onAccepted={() => {
            setReview(null);
            toast('验收完成，成品已归档到物料清单');
          }} />
      )}
      {selection.size > 0 && (
        <div className="as-selbar" role="toolbar" aria-label="批量操作">
          <span className="as-sel-count">已选 {selection.size} 项</span>
          <button type="button" className="as-sel-cancel" onClick={() => setSelection(new Set())}>
            取消
          </button>
          <span className="as-sel-sep" aria-hidden />
          {view === 'trash' ? (
            <>
              <button type="button" disabled={bulkBusy} onClick={() => void restoreMany(selectedIds)}>
                <RotateCcw size={15} aria-hidden />
                恢复
              </button>
              <button
                type="button"
                className="danger"
                disabled={bulkBusy}
                onClick={() => setConfirm({ kind: 'purge', ids: selectedIds })}
              >
                <Trash2 size={15} aria-hidden />
                彻底删除
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => {
                  setTagInput('');
                  setTagModal(true);
                }}
              >
                <Tags size={15} aria-hidden />
                打标签
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => {
                  setMoveTarget('');
                  setMoveModal(true);
                }}
              >
                <FolderInput size={15} aria-hidden />
                移动
              </button>
              <button
                type="button"
                className="danger"
                disabled={bulkBusy}
                onClick={() => void trashMany(selectedIds)}
              >
                <Trash2 size={15} aria-hidden />
                删除
              </button>
            </>
          )}
        </div>
      )}

      {pageDrag && (
        <div className="as-dropveil" aria-hidden>
          <Upload size={28} />
          <b>松开即可上传到「{currentFolderName}」</b>
          <span>PNG / JPEG · 单张最大 32MB</span>
        </div>
      )}

      {uploadOpen &&
        createPortal(
          <Modal
            title="上传素材"
            subtitle="PNG / JPEG · 单张不超过 32MB · 可多选"
            wide
            onClose={closeUpload}
            footer={
              <>
                <button
                  type="button"
                  className="as-btn ghost"
                  disabled={uploading}
                  onClick={closeUpload}
                >
                  取消
                </button>
                {allUploadsDone ? (
                  <button type="button" className="as-btn primary" onClick={closeUpload}>
                    完成
                  </button>
                ) : (
                  <button
                    type="button"
                    className="as-btn primary"
                    disabled={uploading || pendingUploads === 0}
                    onClick={() => void runUpload()}
                  >
                    {uploading ? (
                      <>
                        <LoaderCircle size={15} className="as-spin" aria-hidden />
                        上传中 {doneUploads}/{uploadItems.length}
                      </>
                    ) : (
                      <>
                        <Upload size={15} aria-hidden />
                        {uploadItems.some((item) => item.status === 'error') ? '重试' : '上传'} {pendingUploads} 个文件
                      </>
                    )}
                  </button>
                )}
              </>
            }
          >
            <div
              className={`as-updrop${uploadDrag ? ' over' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setUploadDrag(true);
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                setUploadDrag(false);
              }}
              onDrop={uploadDrop}
            >
              <Upload size={22} aria-hidden />
              <b>点击选择图片，或拖拽到这里</b>
              <span>支持一次选择多张</span>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPT}
                multiple
                hidden
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  addFiles(Array.from(e.target.files ?? []));
                  e.currentTarget.value = '';
                }}
              />
            </div>

            {uploadItems.length > 0 && (
              <ul className="as-uplist">
                {uploadItems.map((item) => (
                  <li key={item.key} className={`as-upitem ${item.status}`}>
                    <img src={item.preview} alt="" />
                    <div className="as-upinfo">
                      <b title={item.file.name}>{item.file.name}</b>
                      <span>
                        {formatSize(item.file.size)}
                        {item.error ? ` · ${item.error}` : ''}
                      </span>
                      {(item.status === 'uploading' || item.status === 'done') && (
                        <span className="as-upbar">
                          <i style={{ width: `${item.progress}%` }} />
                        </span>
                      )}
                    </div>
                    <span className="as-upstate" aria-hidden>
                      {item.status === 'done' ? (
                        <Check size={16} />
                      ) : item.status === 'error' ? (
                        <AlertTriangle size={15} />
                      ) : item.status === 'uploading' ? (
                        <LoaderCircle size={15} className="as-spin" />
                      ) : null}
                    </span>
                    {!uploading && item.status !== 'done' && (
                      <button
                        type="button"
                        className="as-upx"
                        aria-label={`移除 ${item.file.name}`}
                        onClick={() => removeUploadItem(item.key)}
                      >
                        <X size={14} aria-hidden />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <div className="as-upoptions">
              <label className="as-field">
                <span>目标文件夹</span>
                <select
                  value={uploadFolder}
                  disabled={uploading}
                  onChange={(e) => setUploadFolder(e.target.value)}
                >
                  <option value="">未分类（根目录）</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="as-field">
                <span>标签（可选，逗号分隔）</span>
                <input
                  type="text"
                  value={uploadTags}
                  disabled={uploading}
                  placeholder="如：湿地, 海报底图"
                  onChange={(e) => setUploadTags(e.target.value)}
                />
              </label>
            </div>
          </Modal>,
          document.body,
        )}

      {tagModal &&
        createPortal(
          <Modal
            title="批量打标签"
            subtitle={`标签将合并到已选 ${selection.size} 个素材的现有标签。`}
            onClose={() => setTagModal(false)}
            footer={
              <>
                <button type="button" className="as-btn ghost" onClick={() => setTagModal(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="as-btn primary"
                  disabled={bulkBusy || !tagInput.trim()}
                  onClick={() => void applyBulkTags()}
                >
                  <Tags size={15} aria-hidden />
                  应用标签
                </button>
              </>
            }
          >
            <label className="as-field">
              <span>新标签（逗号分隔，重复标签会自动去重）</span>
              <input
                type="text"
                autoFocus
                value={tagInput}
                placeholder="如：camp, 湿地"
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void applyBulkTags();
                  }
                }}
              />
            </label>
            {tags.length > 0 && (
              <>
                <p className="as-modal-note">从已有标签中快速选择：</p>
                <div className="as-suggest">
                  {tags.map(([tag]) => (
                    <button
                      key={tag}
                      type="button"
                      className="as-chip"
                      onClick={() =>
                        setTagInput((prev) => {
                          const current = parseTags(prev);
                          if (current.includes(tag)) return prev;
                          return [...current, tag].join(', ');
                        })
                      }
                    >
                      + {tag}
                    </button>
                  ))}
                </div>
              </>
            )}
          </Modal>,
          document.body,
        )}

      {moveModal &&
        createPortal(
          <Modal
            title="移动到文件夹"
            subtitle={`已选 ${selection.size} 个素材`}
            onClose={() => setMoveModal(false)}
            footer={
              <>
                <button type="button" className="as-btn ghost" onClick={() => setMoveModal(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="as-btn primary"
                  disabled={bulkBusy}
                  onClick={() => void applyMove()}
                >
                  <FolderInput size={15} aria-hidden />
                  移动到这里
                </button>
              </>
            }
          >
            <div className="as-move-list" role="radiogroup" aria-label="目标文件夹">
              <button
                type="button"
                role="radio"
                aria-checked={moveTarget === ''}
                className={`as-move-item${moveTarget === '' ? ' on' : ''}`}
                onClick={() => setMoveTarget('')}
              >
                <ImageIcon size={16} aria-hidden />
                <span>未分类（根目录）</span>
                <span className="as-move-count">{folderCounts.root}</span>
              </button>
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  role="radio"
                  aria-checked={moveTarget === folder.id}
                  className={`as-move-item${moveTarget === folder.id ? ' on' : ''}`}
                  onClick={() => setMoveTarget(folder.id)}
                >
                  <FolderIcon size={16} aria-hidden />
                  <span>{folder.name}</span>
                  <span className="as-move-count">{folderCounts.byFolder.get(folder.id) ?? 0}</span>
                </button>
              ))}
            </div>
          </Modal>,
          document.body,
        )}

      {confirm &&
        createPortal(
          <Modal
            title={confirm.kind === 'purge' ? '彻底删除素材？' : '删除文件夹？'}
            onClose={() => setConfirm(null)}
            footer={
              <>
                <button type="button" className="as-btn ghost" onClick={() => setConfirm(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="as-btn danger"
                  disabled={bulkBusy}
                  onClick={() => void runConfirm()}
                >
                  <Trash2 size={15} aria-hidden />
                  {confirm.kind === 'purge' ? '彻底删除' : '删除文件夹'}
                </button>
              </>
            }
          >
            <div className="as-confirm-body">
              <span className="as-warn">
                <AlertTriangle size={19} aria-hidden />
              </span>
              <p>
                {confirm.kind === 'purge'
                  ? `将永久删除 ${confirm.ids.length} 个素材及其磁盘文件，删除后无法恢复。`
                  : `「${confirm.folder.name}」将被删除。仅空文件夹可以删除，文件夹里的素材不会受影响。`}
              </p>
            </div>
          </Modal>,
          document.body,
        )}

      {shareTarget && (
        <GlassModal
          open
          onClose={() => { if (!sharing) setShareTarget(null); }}
          width={480}
          title={shareTarget.workspaceId ? '取消共享？' : '共享到团队？'}
          subtitle={`素材「${shareTarget.filename}」`}
        >
          {shareTarget.workspaceId ? (
            <div className="as-share-form">
              <p className="as-share-lead">
                取消后，团队成员将看不到此素材；素材会回到你的个人素材库。已在使用它的项目不受影响。
              </p>
              <div className="as-share-actions">
                <button type="button" className="mini-btn" onClick={() => setShareTarget(null)} disabled={sharing}>
                  保留共享
                </button>
                <button type="button" className="mini-btn cl-danger-btn" onClick={() => void runShare()} disabled={sharing}>
                  {sharing && <LoaderCircle size={15} className="as-spin" aria-hidden />}
                  {sharing ? '正在取消…' : '取消共享'}
                </button>
              </div>
            </div>
          ) : teams.length === 0 ? (
            <div className="as-share-form">
              <p className="as-share-lead">
                你还没有可写的团队空间。先创建或加入一个团队，才能把素材共享给同事。
              </p>
              <div className="as-share-actions">
                <button type="button" className="mini-btn" onClick={() => setShareTarget(null)}>取消</button>
                {select && (
                  <button type="button" className="mini-btn pj-primary" onClick={() => { setShareTarget(null); select('study-team'); }}>
                    去团队协作
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="as-share-form">
              <div className="as-share-team">
                <UsersRound size={17} aria-hidden />
                <div>
                  <b>{teams.find((t) => t.id === shareTeamId)?.name ?? teams[0]!.name}</b>
                  <span>{teams.find((t) => t.id === shareTeamId)?.memberCount ?? teams[0]!.memberCount} 位成员可见</span>
                </div>
                {teams.length > 1 && (
                  <select value={shareTeamId || teams[0]!.id} onChange={(e) => setShareTeamId(e.target.value)} aria-label="选择共享到的团队">
                    {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                )}
              </div>
              <div className="cl-warn">
                <Share2 size={16} aria-hidden />
                <span>共享后，团队成员将能看到并使用此素材。素材会离开个人文件夹（文件夹是个人容器），原文件仍保留。</span>
              </div>
              <div className="as-share-actions">
                <button type="button" className="mini-btn" onClick={() => setShareTarget(null)} disabled={sharing}>取消</button>
                <button type="button" className="mini-btn pj-primary" onClick={() => void runShare()} disabled={sharing}>
                  {sharing && <LoaderCircle size={15} className="as-spin" aria-hidden />}
                  {sharing ? '正在共享…' : `共享到「${teams.find((t) => t.id === shareTeamId)?.name ?? teams[0]!.name}」`}
                </button>
              </div>
            </div>
          )}
        </GlassModal>
      )}
    </div>
  );
}

/* ---------- card ---------- */

interface AssetCardProps {
  asset: Asset;
  selected: boolean;
  trashed: boolean;
  /** 已共享时的团队空间名称。 */
  teamName?: string;
  /** fixture 模式下该团队归属是本地模拟的。 */
  demo?: boolean;
  /** 非空时共享/取消共享不可用，值作为原因提示。 */
  shareBlocked?: string;
  onReview: (asset: Asset) => void;
  onToggle: (id: string) => void;
  onTrash: (id: string) => void;
  onRestore: (id: string) => void;
  onShare: (asset: Asset) => void;
}

function AssetCard({ asset, selected, trashed, teamName, demo, shareBlocked, onReview, onToggle, onTrash, onRestore, onShare }: AssetCardProps) {
  const inTeam = !!asset.workspaceId;
  const isImage = asset.mediaKind ? asset.mediaKind === 'image' : asset.contentType === 'image/png' || asset.contentType === 'image/jpeg';
  const docLabel = asset.contentType === 'application/pdf' ? 'PDF' : asset.contentType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ? 'DOCX' : '文档';
  return (
    <article
      className={`as-card${selected ? ' on' : ''}${trashed ? ' trashed' : ''}`}
      role="checkbox"
      aria-checked={selected}
      aria-label={asset.filename}
      tabIndex={0}
      title={trashed ? '回收站中的素材' : `${asset.filename} · 双击查看原图`}
      onClick={() => onToggle(asset.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggle(asset.id);
        }
      }}
      onDoubleClick={() => {
        if (!trashed) window.open(fileUrl(asset.url), '_blank', 'noopener');
      }}
    >
      <div className="as-thumb">
        {trashed ? (
          <span className="as-thumb-gone">
            <ImageIcon size={26} aria-hidden />
          </span>
        ) : isImage ? (
          <img
            src={fileUrl(asset.url)}
            alt={asset.filename}
            loading="lazy"
            onError={(e) => {
              e.currentTarget.style.visibility = 'hidden';
            }}
          />
        ) : (
          <span className="as-thumb-doc" title={`${docLabel} 文档，双击打开`}>
            <FileText size={30} aria-hidden />
            <em>{docLabel}</em>
          </span>
        )}
        <span className="as-check" aria-hidden>
          {selected && <Check size={13} />}
        </span>
        {!trashed && (
          <span
            className={`as-share-badge${inTeam ? ' is-team' : ''}`}
            title={inTeam ? `已共享到「${teamName ?? '团队空间'}」` : '个人素材，仅自己可见'}
          >
            {inTeam ? <UsersRound size={11} aria-hidden /> : <UserRound size={11} aria-hidden />}
            {inTeam ? '团队' : '个人'}
            {demo && inTeam && <i>演示</i>}
          </span>
        )}
        <div className="as-thumb-actions">
          {trashed ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRestore(asset.id);
              }}
              aria-label={`恢复 ${asset.filename}`}
              title="恢复"
            >
              <RotateCcw size={14} aria-hidden />
            </button>
          ) : (
            <>
              <button
                type="button"
                className={inTeam ? 'share is-on' : 'share'}
                disabled={!!shareBlocked}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!shareBlocked) onShare(asset);
                }}
                aria-label={inTeam ? `取消共享 ${asset.filename}` : `共享 ${asset.filename} 到团队`}
                title={shareBlocked ?? (inTeam ? '取消共享' : '共享到团队')}
              >
                {inTeam ? <UserRoundX size={14} aria-hidden /> : <Share2 size={14} aria-hidden />}
              </button>
              <a
                href={fileUrl(asset.url)}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                aria-label={`查看 ${asset.filename} 原图`}
                title="查看原图"
              >
                <Download size={14} aria-hidden />
              </a>
              <button
                type="button"
                className="danger"
                onClick={(e) => {
                  e.stopPropagation();
                  onTrash(asset.id);
                }}
                aria-label={`将 ${asset.filename} 移入回收站`}
                title="移入回收站"
              >
                <Trash2 size={14} aria-hidden />
              </button>
            </>
          )}
        </div>
        {trashed && <span className="as-trash-tag">回收站</span>}
      </div>
      <div className="as-card-meta">
        <b title={asset.filename}>{asset.filename}</b>
        <span>
          {isImage ? `${asset.width} × ${asset.height} · ` : `${docLabel} · `}
          {formatSize(asset.size)}
        </span>
        {!trashed && asset.projectId && asset.materialId && asset.materialRowId && (
          <button type="button" className="mini-btn" aria-label={`验收物料 ${asset.filename}`}
            onClick={e => { e.stopPropagation(); onReview(asset); }} onDoubleClick={e => e.stopPropagation()}>
            <Check size={14} aria-hidden />验收物料
          </button>
        )}
        {asset.tags.length > 0 && (
          <div className="as-card-tags">
            {asset.tags.slice(0, 2).map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
            {asset.tags.length > 2 && <span className="as-tag-more">+{asset.tags.length - 2}</span>}
          </div>
        )}
      </div>
    </article>
  );
}

/* ---------- modal shell ---------- */

interface ModalProps {
  title: string;
  subtitle?: string;
  wide?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}

function Modal({ title, subtitle, wide, onClose, footer, children }: ModalProps) {
  return (
    <div data-study-pages="">
    <div
      className="as-veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
    >
      <div className={`as-modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="as-modal-x" onClick={onClose} aria-label="关闭">
            <X size={17} aria-hidden />
          </button>
        </header>
        <div className="as-modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
    </div>
  );
}
