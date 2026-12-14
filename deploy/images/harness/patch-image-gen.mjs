#!/usr/bin/env node
/**
 * 构建期补丁：dsh-image-gen 0.12.5 的三处行为修复（不 fork npm 包、不改宿主源码）。
 *
 * 1) 生图工作台记住用户选的模型（2026-12-05）
 *    插件自带的 Model 下拉只写 React state，刷新/重开工作台就回到 profile 默认模型。
 *    这里把选择存进 localStorage（dsh-ig:studio:model），刷新后在平台下发的候选列表内恢复。
 *
 * 2) 无限画布补落：生图完成后图片不再依赖「手动切一次无限画布」（2026-12-05）
 *    - 对话里的生图结果（pushTlLandingsLive）原来只在画布已挂载时入队，画布没开就整张丢掉；
 *      改为始终入队，下一次画布挂载时补落。
 *    - 最后一个画布卸载时原来会删掉 fromConversation / onlyWhileCanvasOpen 的待落项，
 *      导致「发送到画布」后立刻切页丢图；改为保留队列，只由「清空画布」清空。
 *
 * 3) 画布常驻：StudioView 挂载期间 tldraw 不再随「预览/无限画布」切换而卸载
 *    - 原来 canvasSurface !== "infinite" 时整块画布卸载，落地消费者随之消失；生成在
 *      preview 界面完成时图片只能留在队列里，用户必须手动切回无限画布才补落。
 *    - 现在画布始终挂载（预览界面下 display:none 隐藏），消费者一直在；切到无限画布
 *      时同一编辑器直接显示，不再重挂载、不再依赖持久化落盘时序。
 *
 * 4) 主输入栏生图切换器的中文标签（2026-12-05）
 *    - 插件把 `conversation.input.right` 插槽里的 provider pill 标成「OpenAI 兼容」，
 *      对运营人员是技术黑话；本部署只有网关内两个生图模型，胶囊实际是生图模型
 *      切换器。中文标签改为「生图」，与用户「在输入框那行切 flare/sunburst」的
 *      使用记忆一致；菜单标题仍是「生图模型」，英文界面不变。
 *
 * 5) 研学物料工作台的挂载点（2026-12-08）
 *    - 生图工作台（StudioView）是一个整体组件，没有给外部留位置。这里只开三个口子：
 *      左侧一个位置、生成面板顶部一个位置，以及一个「用这段提示词和比例发起生成」的函数。
 *    - 物料库、动态表单、15 种物料的规格和提示词都不在这里，在
 *      plugins/study-material-design/src/client/studio/（正常源码，有测试）。
 *      它通过 window.__yxStudioSlots = { Left, Right } 注册两个组件；没注册时工作台和原来完全一样。
 *    - 生成仍然走插件自己的 submit()：模型、积分、画布落图、历史记录都是原有路径。
 *    - v2（2026-12-09，交互重构）：多开一个画布空状态的位置（Canvas），接口里增加
 *      切到预览画布、打开/收起两侧面板、取消生成、切换模型与画质、当前选中的图。
 *      物料模式用的是插件自带的「预览」画布（有生成中状态、结果操作条、缩放），
 *      无限画布仍然可以从工具栏切过去。
 *    - v3（2026-12-09）：增加 refine(说明)——以画布上当前这张图为底图，按一句话修改。
 *      走的是插件自己的「继续编辑（垫图）」和图生图提交，这里只是替用户点了那两下。
 *    - v4（2026-12-08，图像工作台差异化 1.3）：generate 增加第三个参数 { reference: File }——
 *      把一张指定的图（本项目的「项目主视觉」）作为参考图一起发给生图模型；同时给出
 *      selectedBlob()（取画布上这张图的字节，用来登记为项目主视觉）和 canReference
 *      （当前模型有没有图生图模式，没有时界面就不给「参考主视觉」开关）。
 *      参考图通道本身没有在真实出图上验证过，界面留了开关，关掉就退回纯文字描述。
 *
 * 6) 预览工具栏先紧凑、绝不重叠（2026-12-08）
 *    - 上游固定 520px 才进入紧凑模式，但全标签工具栏实际约需 800px；在 Retina/窄侧栏
 *      宽度下，右侧「新建生成」会压住中间的放大按钮。
 *    - 这里把紧凑阈值提高到 820px，并让 compact 按钮真正只剩图标（fit 的文字是裸文本节点，
 *      原来的 button>span 规则藏不掉）。grid 轨道允许收缩，极端窄宽时宁可裁剪也不互相压住。
 *
 * 用法：node patch-image-gen.mjs <path/to/dsh-image-gen/lib/client.js>
 * 版本不匹配或锚点缺失时构建失败，禁止静默产出没有修复的镜像。
 */
import { readFileSync, writeFileSync } from 'node:fs'

const target = process.argv[2]
if (!target) {
  console.error('usage: patch-image-gen.mjs <client.js>')
  process.exit(2)
}

const MARK_MODEL = 'dsh-ig:studio:model'
const MARK_LANDING = 'yx-landing-keep-v1'
const MARK_CANVAS = 'yx-canvas-keepalive-v2'
const MARK_COLUMN = 'yx-canvas-column-pos-v1'
const MARK_CAMERA = 'yx-canvas-camera-guard-v1'
const MARK_PILL = 'yx-pill-label-v1'
const MARK_MATERIALS = 'yx-material-studio-v3'
const MARK_TOOLBAR = 'yx-canvas-toolbar-overlap-v1'
const MARK_DELETE = 'yx-gallery-delete-fast-v1'
const MARK_HERO = 'yx-hero-reference-v1'
const MARK_MATERIAL_SUBMIT = 'yx-material-scoped-submit-v1'

const source = readFileSync(target, 'utf8')
let patched = source
const applied = []

function uniqueIndex(haystack, needle, label) {
  const first = haystack.indexOf(needle)
  const last = haystack.lastIndexOf(needle)
  if (first < 0) {
    console.error(`[patch-image-gen] anchor missing (${label}): ${needle.slice(0, 80)}`)
    process.exit(1)
  }
  if (first !== last) {
    console.error(`[patch-image-gen] anchor not unique (${label}): ${needle.slice(0, 80)}`)
    process.exit(1)
  }
  return first
}

// ---- 1) Model selection persistence -------------------------------------------------------
if (patched.includes(MARK_MODEL)) {
  applied.push('model: already present')
} else {
  const useStateAnchor = 'const [model, setModel] = (0, react.useState)("");'
  const applyAnchor = 'setModel(profile.model);'
  for (const [anchor, label] of [[useStateAnchor, 'model:useState'], [applyAnchor, 'model:apply']]) {
    uniqueIndex(patched, anchor, label)
  }
  const useStatePatch =
    'const [model, setModel] = (0, react.useState)(() => { try { return window.localStorage.getItem("' +
    MARK_MODEL +
    '") || ""; } catch { return ""; } });\n' +
    '\t\t\t(0, react.useEffect)(() => { try { if (model) window.localStorage.setItem("' +
    MARK_MODEL +
    '", model); } catch {} }, [model]);'
  const applyPatch =
    'setModel((prev) => studioModelOptionsForMode(profile, "generate").some((option) => option.value === prev) ? prev : profile.model);'
  patched = patched.split(useStateAnchor).join(useStatePatch).split(applyAnchor).join(applyPatch)
  applied.push('model')
}

// ---- 2) Landing queue survives an unmounted canvas ----------------------------------------
if (patched.includes(MARK_LANDING)) {
  applied.push('landing: already present')
} else {
  const liveAnchor = 'if (consumers.size > 0) pushTlLandings(items);'
  uniqueIndex(patched, liveAnchor, 'landing:pushLive')
  patched = patched.replace(
    liveAnchor,
    '/* ' + MARK_LANDING + ': queue even without a mounted canvas */ pushTlLandings(items);',
  )

  const dropAnchor =
    'for (const [id, item] of pending$1) if (item.fromConversation || item.onlyWhileCanvasOpen) pending$1.delete(id);'
  uniqueIndex(patched, dropAnchor, 'landing:dropOnUnmount')
  patched = patched.replace(dropAnchor, '/* ' + MARK_LANDING + ': keep pending until a canvas lands it */')
  applied.push('landing')
}

// ---- 3) Keep the tldraw canvas mounted while the Studio is open --------------------------
if (patched.includes(MARK_CANVAS)) {
  applied.push('canvas: already present')
} else {
  const canvasStart = 'canvasSurface === "infinite" ? (0, react_jsx_runtime.jsx)(StudioCanvasGate, {'
  const canvasEnd = '}) : (0, react_jsx_runtime.jsx)("div", {'
  const start = uniqueIndex(patched, canvasStart, 'canvas:start')
  const end = patched.indexOf(canvasEnd, start + canvasStart.length)
  if (end < 0) {
    console.error('[patch-image-gen] anchor missing (canvas:end)')
    process.exit(1)
  }
  // A display:none canvas has a zero-size viewport: tldraw then clamps its camera
  // (observed 5% zoom) and landing fits become meaningless. Keep a real layout size
  // while hidden instead: absolute inside the canvas column, invisible, no input.
  const replacement =
    '(0, react_jsx_runtime.jsx)("div", {\n' +
    '\t\t\t\t\t\t\t\t\t\t\t"data-yx-canvas-keepalive": "' + MARK_CANVAS + '",\n' +
    '\t\t\t\t\t\t\t\t\t\t\tstyle: canvasSurface === "infinite" ? { display: "flex", flexDirection: "column", flex: "1 1 0", minHeight: 0, height: 0, position: "relative" } : { display: "flex", flexDirection: "column", position: "absolute", inset: 0, visibility: "hidden", pointerEvents: "none" },\n' +
    '\t\t\t\t\t\t\t\t\t\t\tchildren: (0, react_jsx_runtime.jsx)(StudioCanvasGate, {\n' +
    '\t\t\t\t\t\t\t\t\t\t\t\tstate: canvasLicenseState,\n' +
    '\t\t\t\t\t\t\t\t\t\t\t\tloadingLabel: t("canvasLoading"),\n' +
    '\t\t\t\t\t\t\t\t\t\t\t\tchildren: (0, react_jsx_runtime.jsx)(StudioTlCanvas, {\n' +
    '\t\t\t\t\t\t\t\t\t\t\t\t\tlang,\n' +
    '\t\t\t\t\t\t\t\t\t\t\t\t\tlicenseKey: config?.tldrawLicenseKey\n' +
    '\t\t\t\t\t\t\t\t\t\t\t\t})\n' +
    '\t\t\t\t\t\t\t\t\t\t\t})\n' +
    '\t\t\t\t\t\t\t\t\t\t}), canvasSurface === "preview" && (0, react_jsx_runtime.jsx)("div", {'
  patched = patched.slice(0, start) + replacement + patched.slice(end + canvasEnd.length)
  applied.push('canvas')
}

// ---- 3b) Anchor the hidden canvas inside the canvas column --------------------------------
// The absolute keep-alive wrapper needs a positioned parent that is exactly the canvas
// column, otherwise inset:0 would size it to the whole workbench.
if (patched.includes(MARK_COLUMN)) {
  applied.push('column: already present')
} else {
  const columnAnchor = 'className: "dsh-ig-canvas-column",'
  uniqueIndex(patched, columnAnchor, 'column:main')
  patched = patched.replace(
    columnAnchor,
    columnAnchor + ' /* ' + MARK_COLUMN + ' */ style: { position: "relative" },',
  )
  applied.push('column')
}

// ---- 4) Do not touch the camera while the canvas is hidden --------------------------------
// The keep-alive canvas has a zero-size viewport while the preview surface is showing.
// Fit/zoom calls made against that viewport leave the visible canvas at a tiny zoom
// (observed 5%) after switching back. Shapes are still placed around the camera centre,
// which is stable while hidden, so only the fit step needs to be skipped.
if (patched.includes(MARK_CAMERA)) {
  applied.push('camera: already present')
} else {
  const cameraAnchor =
    'if (!(originX >= viewport.minX && originY >= viewport.minY && originX + blockWidth <= viewport.maxX && originY + blockHeight <= viewport.maxY)) {'
  uniqueIndex(patched, cameraAnchor, 'camera:fit')
  patched = patched.replace(
    cameraAnchor,
    '/* ' + MARK_CAMERA + ': skip fits against a zero-size hidden viewport */ ' +
      'if (viewport.w > 0 && viewport.h > 0 && !(originX >= viewport.minX && originY >= viewport.minY && originX + blockWidth <= viewport.maxX && originY + blockHeight <= viewport.maxY)) {',
  )
  applied.push('camera')
}

// ---- 5) Composer pill reads as an image-model switcher, not "OpenAI compatible" -----------
// The deployment has exactly one image provider (the gateway) with two models, so the
// provider name is jargon in a pill that operators read as the flare/sunburst switcher.
if (patched.includes(MARK_PILL)) {
  applied.push('pill: already present')
} else {
  const pillAnchor =
    'children: pillButtonLabel(current, PILL_PROVIDER_LABELS[lang][current], snapshot.value, currentChannel === void 0 ? void 0 : localizeChannelLabel(currentChannel.label, lang))'
  uniqueIndex(patched, pillAnchor, 'pill:buttonLabel')
  patched = patched.replace(
    pillAnchor,
    'children: current === "openai-compat" ? t("pillLabel") /* ' +
      MARK_PILL +
      ': operator-facing label */ : ' +
      pillAnchor.slice('children: '.length),
  )
  applied.push('pill')
}

// ---- 5) Material studio mount points ------------------------------------------------------
if (patched.includes(MARK_MATERIALS)) {
  applied.push('materials: already present')
} else {
  // (a) bridge: state + generate(), declared right before StudioView's return
  const returnAnchor =
    'return (0, react_jsx_runtime.jsxs)("section", {\n\t\t\t\tref: workbenchRootRef,\n\t\t\t\tclassName: "dsh-ig-workbench",'
  uniqueIndex(patched, returnAnchor, 'materials:return')
  const bridge = [
    '/* ' + MARK_MATERIALS + ': mount points for the study material library and form */',
    'const [yxTick, setYxTick] = (0, react.useState)(0);',
    'const yxPendingRef = (0, react.useRef)(null);',
    '(0, react.useEffect)(() => {',
    '\tconst bump = () => setYxTick((n) => n + 1);',
    '\twindow.addEventListener("yx-studio-slots", bump);',
    '\treturn () => window.removeEventListener("yx-studio-slots", bump);',
    '}, []);',
    '(0, react.useEffect)(() => {',
    '\tconst pending = yxPendingRef.current;',
    '\tif (pending === null || prompt !== pending.prompt) return;',
    '\tif (pending.edit ? mode !== "edit" || references.length === 0 : mode !== "generate" || pending.ratio !== void 0 && ratio !== pending.ratio) return;',
    '\tyxPendingRef.current = null;',
    '\tsubmit();',
    '});',
    'const yxSlots = typeof window === "undefined" ? void 0 : window.__yxStudioSlots;',
    'const yxApi = {',
    '\ttick: yxTick,',
    '\tgenerating: isGenerating,',
    '\tconfigured: activeProfile?.configured === true,',
    '\tratios: (activeProfile?.ratioOptions ?? []).map((option) => option.value),',
    '\terror,',
    '\trecentCollapsed: sidebarCollapsed,',
    '\tcollapseRecent: () => { railToggledByUserRef.current = true; setSidebarCollapsed(true); },',
    '\texpandRecent: () => { railToggledByUserRef.current = true; setSidebarCollapsed(false); },',
    '\tsurface: canvasSurface,',
    '\tshowPreview: () => { setCanvasSurface("preview"); },',
    '\tpanelOpen: !generateCollapsed,',
    '\topenPanel: () => { setGenerateCollapsed(false); },',
    '\tcancel: cancelGeneration,',
    '\tmodel,',
    '\tmodels: activeProfile === void 0 ? [] : studioModelOptionsForMode(activeProfile, "generate"),',
    '\tsetModel,',
    '\tquality: selectedGenerationQuality,',
    '\tqualities: activeProfile?.generationQualityOptions ?? [],',
    '\tsetQuality: setGenerationQuality,',
    '\tselected: selected === null ? null : { id: selected.id, prompt: selected.prompt },',
    '\tstartNew,',
    '\trefine: (instruction) => {',
    '\t\tif (isGenerating || selected === null) return;',
    '\t\tyxPendingRef.current = { prompt: instruction, edit: true };',
    '\t\tsetError(null);',
    '\t\tclearAllReferences();',
    '\t\tif (activeProfile?.ratioOptions?.some((option) => option.value === selected.aspectRatio)) setRatio(selected.aspectRatio);',
    '\t\tsetPrompt(instruction);',
    '\t\tsetTimeout(() => { void continueEdit(); }, 0);',
    '\t},',
    '\tgenerate: (nextPrompt, nextRatio) => {',
    '\t\tif (isGenerating) return;',
    '\t\tyxPendingRef.current = { prompt: nextPrompt, ratio: nextRatio };',
    '\t\tsetError(null);',
    '\t\tsetMode("generate");',
    '\t\tif (nextRatio !== void 0) setRatio(nextRatio);',
    '\t\tsetPrompt(nextPrompt);',
    '\t\tsetYxTick((n) => n + 1);',
    '\t}',
    '};',
    '',
  ].join('\n\t\t\t')
  patched = patched.replace(returnAnchor, bridge + returnAnchor)

  // (b) left slot: first child of the workbench grid
  const gridAnchor =
    'className: `dsh-ig-workbench-grid ${sidebarCollapsed ? "is-sidebar-collapsed" : ""} ${generateCollapsed ? "is-generate-collapsed" : ""}`,\n\t\t\t\t\t\tchildren: [\n'
  uniqueIndex(patched, gridAnchor, 'materials:grid')
  patched = patched.replace(
    gridAnchor,
    gridAnchor + '\t\t\t\t\t\t\tyxSlots?.Left ? (0, react_jsx_runtime.jsx)(yxSlots.Left, { api: yxApi }, "yx-materials") : null,\n',
  )

  // (c) right slot: between the generate panel's title and the native form
  const formAnchor = '}), (0, react_jsx_runtime.jsxs)("div", {\n\t\t\t\t\t\t\t\t\tclassName: "dsh-ig-generator-form",'
  uniqueIndex(patched, formAnchor, 'materials:form')
  patched = patched.replace(
    formAnchor,
    '}), yxSlots?.Right ? (0, react_jsx_runtime.jsx)(yxSlots.Right, { api: yxApi }, "yx-material-form") : null, (0, react_jsx_runtime.jsxs)("div", {\n\t\t\t\t\t\t\t\t\tclassName: "dsh-ig-generator-form",',
  )
  // (d) canvas slot: the preview surface's empty state
  const emptyAnchor =
    'selected === null ? (0, react_jsx_runtime.jsxs)("div", {\n\t\t\t\t\t\t\t\t\t\t\tclassName: "dsh-ig-canvas-empty",'
  uniqueIndex(patched, emptyAnchor, 'materials:canvasEmpty')
  patched = patched.replace(
    emptyAnchor,
    'selected === null ? yxSlots?.Canvas ? (0, react_jsx_runtime.jsx)(yxSlots.Canvas, { api: yxApi }, "yx-canvas-empty") : (0, react_jsx_runtime.jsxs)("div", {\n\t\t\t\t\t\t\t\t\t\t\tclassName: "dsh-ig-canvas-empty",',
  )
  applied.push('materials')
}

// ---- 6) Compact the preview toolbar before its controls overlap --------------------------
if (patched.includes(MARK_TOOLBAR)) {
  applied.push('toolbar: already present')
} else {
  const thresholdAnchor = 'const CANVAS_TOOLBAR_COMPACT_WIDTH = 520;'
  uniqueIndex(patched, thresholdAnchor, 'toolbar:threshold')
  patched = patched.replace(
    thresholdAnchor,
    '/* ' + MARK_TOOLBAR + ': full labels need about 800px; compact before overlap */ const CANVAS_TOOLBAR_COMPACT_WIDTH = 820;',
  )

  const gridCssAnchor = '.dsh-ig-canvas-toolbar{height:46px;flex:0 0 46px;display:grid;grid-template-columns:1fr auto 1fr;'
  uniqueIndex(patched, gridCssAnchor, 'toolbar:gridCss')
  patched = patched.replace(
    gridCssAnchor,
    '.dsh-ig-canvas-toolbar{height:46px;flex:0 0 46px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,auto) minmax(0,1fr);',
  )

  const sideCssAnchor = '.dsh-ig-canvas-toolbar-left,.dsh-ig-canvas-toolbar-right{display:flex;align-items:center;gap:6px;min-width:0}'
  uniqueIndex(patched, sideCssAnchor, 'toolbar:sideCss')
  patched = patched.replace(
    sideCssAnchor,
    '.dsh-ig-canvas-toolbar-left,.dsh-ig-canvas-toolbar-right{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden}',
  )

  const centerCssAnchor = '.dsh-ig-canvas-toolbar-center{display:flex;align-items:center;justify-self:center;gap:6px;min-width:0}'
  uniqueIndex(patched, centerCssAnchor, 'toolbar:centerCss')
  patched = patched.replace(
    centerCssAnchor,
    '.dsh-ig-canvas-toolbar-center{display:flex;align-items:center;justify-self:center;gap:6px;min-width:0;overflow:hidden}',
  )

  const compactCssAnchor = '.dsh-ig-canvas-toolbar.is-compact{padding:0 8px;gap:6px}'
  uniqueIndex(patched, compactCssAnchor, 'toolbar:compactCss')
  patched = patched.replace(
    compactCssAnchor,
    compactCssAnchor + '.dsh-ig-canvas-toolbar.is-compact button{font-size:0;width:30px;padding:0}',
  )
  applied.push('toolbar')
}


// ---- 7) Gallery deletion waits only for IndexedDB; disk cleanup in the background ----------
// 上游删除是串行的：先 await 磁盘文件删除 POST（一个云端网络往返，实测 0.4-0.6s），
// 再 await 全量 IndexedDB 读取，最后才做本地删除并关闭弹窗；磁盘清理失败还会中止整个删除。
// 改为：磁盘清理后台并行、失败只警告不回滚；vault 剩余引用统计也在删除后后台计算。
// 弹窗实际只等一个本地 IndexedDB 事务（毫秒级）。
if (patched.includes(MARK_DELETE)) {
  applied.push('delete: already present')
} else {
  const delStartAnchor = 'let deletedFiles = 0;'
  const delIdbAnchor = '\t\t\t\ttry {\n\t\t\t\t\tconst deletedVaultKeys = vaultKeysOf(itemsToDelete);'
  const delStart = uniqueIndex(patched, delStartAnchor, 'delete:diskStart')
  const delIdb = uniqueIndex(patched, delIdbAnchor, 'delete:idbStart')
  if (delIdb < delStart) {
    console.error('[patch-image-gen] delete anchors out of order')
    process.exit(1)
  }
  patched = patched.slice(0, delStart) + '/* yx-gallery-delete-fast-v1: disk cleanup runs in background; the modal only waits for IndexedDB */\n\t\t\t\tconst yxDiskCleanup = deleteWorkspaceFiles && pathsToDelete.length > 0 ? fetch(DELETE_ROUTE, {\n\t\t\t\t\tmethod: "POST",\n\t\t\t\t\theaders: { "content-type": "application/json" },\n\t\t\t\t\tbody: JSON.stringify({ paths: pathsToDelete })\n\t\t\t\t}).then(async (res) => {\n\t\t\t\t\tconst data = await res.json().catch(() => null);\n\t\t\t\t\treturn {\n\t\t\t\t\t\tok: res.ok && data !== null && data.ok !== false && !(Array.isArray(data.failedFiles) && data.failedFiles.length > 0),\n\t\t\t\t\t\tcount: data?.deletedCount ?? 0,\n\t\t\t\t\t\tstatus: res.status\n\t\t\t\t\t};\n\t\t\t\t}).catch(() => ({ ok: false, count: 0, status: 0 })) : Promise.resolve({ ok: true, count: 0, skipped: true });\n\t\t\t\t' + patched.slice(delIdb)

  const delVaultRead = '\t\t\t\t\tconst remainingVaultKeys = vaultKeysOf((await getGalleryItemsStrict()).filter((item) => !idsToDelete.includes(item.id)));\n\t\t\t\t\tawait bulkDeleteGalleryItems(idsToDelete);'
  uniqueIndex(patched, delVaultRead, 'delete:vaultRead')
  patched = patched.replace(delVaultRead, '\t\t\t\t\tawait bulkDeleteGalleryItems(idsToDelete);')

  const delVaultCall = '\t\t\t\t\tdeleteVaultOriginals(deletedVaultKeys, remainingVaultKeys);'
  uniqueIndex(patched, delVaultCall, 'delete:vaultCall')
  patched = patched.replace(delVaultCall, '\t\t\t\t\tgetGalleryItemsStrict().then((yxAll) => deleteVaultOriginals(deletedVaultKeys, vaultKeysOf(yxAll.filter((item) => !idsToDelete.includes(item.id))))).catch(() => {});')

  const delToast = '\t\t\t\tif (deletedFiles > 0) showToast(t("batchDeletedWithFilesToast", {\n\t\t\t\t\tcount: String(idsToDelete.length),\n\t\t\t\t\tfiles: String(deletedFiles)\n\t\t\t\t}));\n\t\t\t\telse showToast(t("batchDeletedToast", { count: String(idsToDelete.length) }));'
  uniqueIndex(patched, delToast, 'delete:toast')
  patched = patched.replace(delToast, '\t\t\t\tshowToast(t("batchDeletedToast", { count: String(idsToDelete.length) }));\n\t\t\t\tyxDiskCleanup.then((yxR) => {\n\t\t\t\t\tif (!yxR || yxR.skipped) return;\n\t\t\t\t\tif (!yxR.ok) showToast("画廊已删除，但工作区磁盘文件清理失败" + (yxR.status ? " (" + String(yxR.status) + ")" : ""));\n\t\t\t\t\telse if (yxR.count > 0) showToast(t("batchDeletedWithFilesToast", {\n\t\t\t\t\t\tcount: String(idsToDelete.length),\n\t\t\t\t\t\tfiles: String(yxR.count)\n\t\t\t\t\t}));\n\t\t\t\t});')
  applied.push('delete')
}

// ---- 8) Project key visual as a reference image (studio v4) --------------------------------
// 挂在 v3 桥接对象上追加，所以对「已经打过 v3 的镜像」和「全新构建」都适用。
if (patched.includes(MARK_HERO)) {
  applied.push('hero: already present')
} else {
  const selectedAnchor = 'selected: selected === null ? null : { id: selected.id, prompt: selected.prompt },'
  uniqueIndex(patched, selectedAnchor, 'hero:selected')
  patched = patched.replace(
    selectedAnchor,
    selectedAnchor + '\n' + [
      '/* ' + MARK_HERO + ': canvas image bytes + whether this model has an image-to-image mode */',
      'selectedBlob: () => selected === null ? null : fetchAttachmentBlob(selected.attachment),',
      'canReference: activeProfile !== void 0 && studioModelOptionsForMode(activeProfile, "edit").length > 0,',
    ].join('\n\t\t\t\t\t'),
  )

  const generateAnchor = [
    'generate: (nextPrompt, nextRatio) => {',
    '\t\t\t\t\tif (isGenerating) return;',
  ].join('\n')
  uniqueIndex(patched, generateAnchor, 'hero:generate')
  patched = patched.replace(
    generateAnchor,
    [
      'generate: (nextPrompt, nextRatio, yxOptions) => {',
      '\t\t\t\t\tif (isGenerating) return;',
      '\t\t\t\t\t/* ' + MARK_HERO + ': one reference image (the project key visual) goes out with the prompt */',
      '\t\t\t\t\tif (yxOptions && yxOptions.reference) {',
      '\t\t\t\t\t\tyxPendingRef.current = { prompt: nextPrompt, edit: true };',
      '\t\t\t\t\t\tsetError(null);',
      '\t\t\t\t\t\tclearAllReferences();',
      '\t\t\t\t\t\tconst yxRefItem = { id: "yx-ref-" + Date.now(), file: yxOptions.reference, previewUrl: URL.createObjectURL(yxOptions.reference) };',
      '\t\t\t\t\t\treferencesRef.current = [yxRefItem];',
      '\t\t\t\t\t\tsetReferences([yxRefItem]);',
      '\t\t\t\t\t\tsetMode("edit");',
      '\t\t\t\t\t\tif (nextRatio !== void 0) setRatio(nextRatio);',
      '\t\t\t\t\t\tsetPrompt(nextPrompt);',
      '\t\t\t\t\t\tsetYxTick((n) => n + 1);',
      '\t\t\t\t\t\treturn;',
      '\t\t\t\t\t}',
    ].join('\n'),
  )
  applied.push('hero')
}


// ---- 9) Material submits have an explicit one-image contract and durable recent entry ----
// Capture scoped options with the queued form inputs. Never infer the charge from the
// last native count or comparison/GIF settings, and never force-change those settings.
if (patched.includes(MARK_MATERIAL_SUBMIT)) {
  applied.push('material-submit: already present')
} else {
  const swap = (before, after, label) => {
    uniqueIndex(patched, before, 'material-submit:' + label)
    patched = patched.replace(before, () => after)
  }
  swap('\t\t\t\tsubmit();\n\t\t\t});\n\t\t\tconst yxSlots',
    '\t\t\t\tvoid submit(pending);\n\t\t\t});\n\t\t\tconst yxSlots', 'queued-submit')
  swap('if (pending.edit ? mode !== "edit" || references.length === 0 : mode !== "generate" || pending.ratio !== void 0 && ratio !== pending.ratio) return;',
    'if (pending.ratio !== void 0 && ratio !== pending.ratio) return;\n\t\t\t\tif (pending.edit ? mode !== "edit" || references.length === 0 : mode !== "generate") return;', 'queued-ratio')
  // A project change clears prior form state but never cancels/resubmits a paid request.
  // Keep the epoch at module scope: a late completion from an unmounted view
  // must not update a subsequently mounted view sharing the native session.
  const sessionMarker = 'const sessions = /* @__PURE__ */ new Map();\n\t\t/** The session of one workbench surface, created on first use. */'
  swap(sessionMarker, 'let yxProjectEpoch = 0;\n\t\t' + sessionMarker, 'global-epoch')
  swap('const yxPendingRef = (0, react.useRef)(null);',
    'const yxPendingRef = (0, react.useRef)(null);\n' +
    '\t\t\t(0, react.useEffect)(() => {\n' +
    '\t\t\t\tif (!window.__yxStudioSlots) return;\n' +
    '\t\t\t\tconst clearProject = () => {\n' +
    '\t\t\t\t\tyxProjectEpoch++;\n' +
    '\t\t\t\t\tyxPendingRef.current = null;\n' +
    '\t\t\t\t\tclearAllReferences();\n' +
    '\t\t\t\t\treferencesRef.current = [];\n' +
    '\t\t\t\t\tsetPrompt("");\n' +
    '\t\t\t\t\tsetError(null);\n' +
    '\t\t\t\t\tsetMode("generate");\n' +
    '\t\t\t\t\tstartNew();\n' +
    '\t\t\t\t\tsession.keepView(void 0);\n' +
    '\t\t\t\t};\n' +
    '\t\t\t\twindow.addEventListener("study:workspace-changed", clearProject);\n' +
    '\t\t\t\treturn () => { window.removeEventListener("study:workspace-changed", clearProject); };\n' +
    '\t\t\t}, [session, Boolean(typeof window !== "undefined" && window.__yxStudioSlots)]);', 'project-reset')
  swap('selected: selected === null ? null : { id: selected.id, prompt: selected.prompt },',
    'selected: selected === null ? null : { id: selected.id, prompt: selected.prompt, projectId: selected.projectId, width: selected.attachment.width, height: selected.attachment.height },', 'selected')
  swap('refine: (instruction) => {\n\t\t\t\t\tif (isGenerating || selected === null) return;',
    'refine: (instruction, yxOptions) => {\n\t\t\t\t\tif (isGenerating || yxPendingRef.current || selected === null || (yxOptions?.count === 1 && selected.projectId !== (yxOptions.projectId ?? null))) return;', 'refine-scope')
  swap('generate: (nextPrompt, nextRatio, yxOptions) => {\n\t\t\t\t\tif (isGenerating) return;',
    'generate: (nextPrompt, nextRatio, yxOptions) => {\n\t\t\t\t\tif (isGenerating || yxPendingRef.current) return;', 'generate-lock')
  const scope = '(yxOptions?.count === 1 ? { yxMaterial: true, projectId: yxOptions.projectId ?? null } : {})'
  swap('yxPendingRef.current = { prompt: instruction, edit: true };',
    'yxPendingRef.current = { prompt: instruction, edit: true, ...' + scope + ' };', 'refine-options')
  swap('yxPendingRef.current = { prompt: nextPrompt, edit: true };',
    'yxPendingRef.current = { prompt: nextPrompt, edit: true, ratio: nextRatio, ...' + scope + ' };', 'reference-options')
  swap('yxPendingRef.current = { prompt: nextPrompt, ratio: nextRatio };',
    'yxPendingRef.current = { prompt: nextPrompt, ratio: nextRatio, ...' + scope + ' };', 'generate-options')
  const oldRefineStart = 'setTimeout(() => { void continueEdit(); }, 0);'
  swap(oldRefineStart, [
    'const job = yxPendingRef.current;',
    'const picked = selected;',
    'let timer;',
    'const attachReference = async () => {',
    '\ttry {',
    '\t\tconst blob = await Promise.race([fetchAttachmentBlob(picked.attachment), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("reference timed out")), 12e3); })]);',
    '\t\tif (yxPendingRef.current !== job) return;',
    '\t\tconst item = { id: "yx-edit-" + Date.now(), attachment: picked.attachment, previewUrl: URL.createObjectURL(blob) };',
    '\t\treferencesRef.current = [item];',
    '\t\tsetReferences([item]);',
    '\t\tsetMode("edit");',
    '\t\tchangeProvider(picked.provider, picked.channel);',
    '\t\tsetYxTick((n) => n + 1);',
    '\t} catch {',
    '\t\tif (yxPendingRef.current !== job) return;',
    '\t\tyxPendingRef.current = null;',
    '\t\tsetError(t("imageLoadFailed"));',
    '\t} finally { if (timer !== void 0) clearTimeout(timer); }',
    '};',
    'void attachReference();',
  ].join('\n\t\t\t\t\t'), 'refine-only-current-project')
  const start = 'const submit = async () => {\n\t\t\t\tif (isGenerating || activeProfile === void 0) return;'
  const end = '\n\t\t\t(0, react.useEffect)(() => {\n\t\t\t\tconst outcome = sessionState.outcome;'
  const from = uniqueIndex(patched, start, 'material-submit:host-start')
  const to = uniqueIndex(patched, end, 'material-submit:host-end')
  let submit = patched.slice(from, to)
  const mod = (before, after, label) => {
    uniqueIndex(submit, before, 'material-submit:' + label)
    submit = submit.replace(before, () => after)
  }
  mod(start, 'const submit = async (yxJob) => {\n\t\t\t\tif (isGenerating || activeProfile === void 0) return;\n' +
    '\t\t\t\t/* ' + MARK_MATERIAL_SUBMIT + ' */ const yxSingle = yxJob?.yxMaterial === true;\n' +
    '\t\t\t\tconst sendsGif = !yxSingle && useGif;\n' +
    '\t\t\t\tconst comparesModels = !yxSingle && comparisonEnabled;\n', 'request-policy')
  mod('if (useGif && mode === "edit" && references.length > 1)', 'if (sendsGif && mode === "edit" && references.length > 1)', 'gif-reference')
  mod('const gifOutput = useGif ?', 'const gifOutput = sendsGif ?', 'gif-output')
  mod('if (useGif && !gifOutput)', 'if (sendsGif && !gifOutput)', 'gif-validation')
  mod('if (comparisonEnabled && comparisonTargets.length < 2)', 'if (comparesModels && comparisonTargets.length < 2)', 'comparison-validation')
  mod('if (!comparisonEnabled && !activeProfile.configured)', 'if (!comparesModels && !activeProfile.configured)', 'profile-validation')
  mod('if (comparisonEnabled) {', 'if (comparesModels) {', 'comparison-request')
  mod('...count > 1 ? { count } : {},', '...yxSingle ? { count: 1 } : count > 1 ? { count } : {},', 'request-count')
  mod('attachment: gen.attachment,\n\t\t\t\t\t\tprompt: payload.prompt,',
    'attachment: gen.attachment,\n\t\t\t\t\t\t...(yxSingle ? { projectId: yxJob.projectId } : {}),\n\t\t\t\t\t\tprompt: payload.prompt,', 'project-tag')
  mod('const view = galleryEntries.length > 1 ? {',
    'const yxHistoryFailed = yxSingle && (await Promise.allSettled(galleryEntries.map(persistGalleryRecord))).some((result) => result.status !== "fulfilled" || !result.value);\n\t\t\t\t\tconst view = galleryEntries.length > 1 ? {', 'durable-history')
  mod('notice: payload.failedCount && payload.failedCount > 0 ? t("partialSuccess", {',
    'notice: yxHistoryFailed ? t("gallerySaveFailed") : payload.failedCount && payload.failedCount > 0 ? t("partialSuccess", {', 'history-error')
  mod('let outcome;\n\t\t\t\ttry {', 'let outcome;\n\t\t\t\tconst yxEpoch = yxProjectEpoch;\n\t\t\t\ttry {', 'submitted-project-epoch')
  mod('session.settle(controller, outcome);', 'session.settle(controller, yxProjectEpoch === yxEpoch && outcome !== void 0 ? { ...outcome, yxEpoch } : void 0);', 'keep-other-project-off-canvas')
  const landing = 'if (startedOnInfinite) pushTlLandings'
  if (submit.split(landing).length !== 3) throw Error('[patch-image-gen] material-submit: expected two canvas landing locations')
  submit = submit.split(landing).join('if (startedOnInfinite && yxProjectEpoch === yxEpoch) pushTlLandings')
  patched = patched.slice(0, from) + submit + patched.slice(to)
  swap('session.markDelivered(outcome.seq);\n\t\t\t\tif (outcome.view !== void 0)', 'session.markDelivered(outcome.seq);\n\t\t\t\tif (outcome.yxEpoch !== void 0 && outcome.yxEpoch !== yxProjectEpoch) return;\n\t\t\t\tif (outcome.view !== void 0)', 'do-not-deliver-former-view')
  applied.push('material-submit')
}

// Reference images always use edit mode. Quote that model, even before switching modes.
const referenceModel = 'referenceModel: activeProfile?.editModel ? studioModelForMode(activeProfile, "edit") : model,'
if (!patched.includes(referenceModel)) {
  const anchor = 'canReference: activeProfile !== void 0 && studioModelOptionsForMode(activeProfile, "edit").length > 0,'
  uniqueIndex(patched, anchor, 'reference-model')
  patched = patched.replace(anchor, () => anchor + '\n\t\t\t\t\t' + referenceModel)
  applied.push('reference-model')
}

// Keep the selected image downloadable but stop a batch when history could not be saved.
if (!patched.includes('historyFailed: selected.historyFailed')) {
  const view = 'const view = galleryEntries.length > 1 ? {'
  const selected = 'projectId: selected.projectId, width: selected.attachment.width,'
  uniqueIndex(patched, view, 'batch-history:view')
  uniqueIndex(patched, selected, 'batch-history:selected')
  patched = patched.replace(view, () => 'if (yxHistoryFailed) for (const record of galleryEntries) record.historyFailed = true;\n\t\t\t\t\t' + view)
    .replace(selected, () => 'historyFailed: selected.historyFailed, ' + selected)
  applied.push('batch-history')
}

// ---- verify -------------------------------------------------------------------------------
for (const [mark, label] of [[MARK_MODEL, 'model'], [MARK_LANDING, 'landing'], [MARK_CANVAS, 'canvas'], [MARK_COLUMN, 'column'], [MARK_CAMERA, 'camera'], [MARK_PILL, 'pill'], [MARK_MATERIALS, 'materials'], [MARK_TOOLBAR, 'toolbar'], [MARK_DELETE, 'delete'], [MARK_HERO, 'hero'], [MARK_MATERIAL_SUBMIT, 'material-submit']]) {
  if (!patched.includes(mark)) {
    console.error(`[patch-image-gen] ${label} patch did not apply`)
    process.exit(1)
  }
}
if (patched === source) {
  console.log(`[patch-image-gen] already patched: ${target}`)
  process.exit(0)
}

writeFileSync(target, patched, 'utf8')
console.log(
  `[patch-image-gen] patched ${target} (${source.length} → ${patched.length} bytes; ${applied.join(', ')})`,
)
