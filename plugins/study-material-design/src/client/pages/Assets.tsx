import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Download,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  Image as ImageIcon,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Tags,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ApiError, fileUrl } from './api.ts';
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
import { toast } from './kit.tsx';

const ACCEPT = 'image/png,image/jpeg';
const MAX_BYTES = 32 * 1024 * 1024;
const SKELETONS = Array.from({ length: 8 }, (_, i) => i);

type View = 'library' | 'trash';
type TypeFilter = 'all' | 'png' | 'jpeg';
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
export function AssetsPage() {
  const [view, setView] = useState<View>('library');
  const [folderSel, setFolderSel] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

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
      setAssets(res.assets);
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
    () => (typeFilter === 'all' ? assets : assets.filter((a) => a.contentType === `image/${typeFilter}`)),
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
                  onToggle={toggleSelect}
                  onTrash={(id) => void trashMany([id])}
                  onRestore={(id) => void restoreMany([id])}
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
    </div>
  );
}

/* ---------- card ---------- */

interface AssetCardProps {
  asset: Asset;
  selected: boolean;
  trashed: boolean;
  onToggle: (id: string) => void;
  onTrash: (id: string) => void;
  onRestore: (id: string) => void;
}

function AssetCard({ asset, selected, trashed, onToggle, onTrash, onRestore }: AssetCardProps) {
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
        ) : (
          <img
            src={fileUrl(asset.url)}
            alt={asset.filename}
            loading="lazy"
            onError={(e) => {
              e.currentTarget.style.visibility = 'hidden';
            }}
          />
        )}
        <span className="as-check" aria-hidden>
          {selected && <Check size={13} />}
        </span>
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
          {asset.width} × {asset.height} · {formatSize(asset.size)}
        </span>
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
