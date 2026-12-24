/**
 * 120fps 零重排分栏拖拽加速补丁（2026-12-19）。
 *
 * 根因：
 * 1. dsh-client-ui-layout 的 DragHandle 在每次 pointermove rAF 都会调用 actions.setRightbar/setSidebar，
 *    触发全屏 CSS Grid 重排 + 左侧对话 Virtualizer 重算 + 右侧 ReactFlow 重建 + iframe 重绘（单帧 100–250ms）。
 * 2. study-execution-canvas 的 ExecutionWorkspace 用 ResizeObserver 对每 1px 宽度变化重建整张 ReactFlow 流程图，
 *    且 84 条时间线卡片未启用 content-visibility 裁剪。
 *
 * 修复（同时烘焙进新版 yx-harness 镜像，并通过 Spawner 兼容仍在运行中的旧容器，刷新即刻生效、零重启）：
 * - DragHandle 拖拽期间仅在 GPU 合成线程以 transform: translate3d(clampedDx,0,0) 移动高清引导线（0.03ms/帧 = 120fps），
 *   拖拽期间对左右栏及 iframe 禁 pointer-events/user-select 避免抢焦与重绘，松手瞬间单帧一次性提交精确宽度；
 * - ExecutionWorkspace 将宽度量化为离散分档（横排单值 1200、竖排 40px 分档）+ 80ms 稳定防抖，
 *   并对时间线卡片开启 content-visibility: auto 与 contain: layout style。
 */

export const SMOOTH_DRAG_MARKER = "/*yx-smooth-drag-v2*/";

const OLD_DRAG_HANDLE =
  `function DragHandle(props){const[dragging,setDragging]=(0,react.useState)(false);const origin=(0,react.useRef)(0);const latest=(0,react.useRef)(0);const frame=(0,react.useRef)(null);const capture=(0,react.useRef)(null);const callbacks=(0,react.useRef)({onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd});callbacks.current={onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd};const endDrag=(0,react.useCallback)(()=>{const active=capture.current;if(active===null)return;capture.current=null;if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null}if(active.element.hasPointerCapture(active.id))active.element.releasePointerCapture(active.id);setDragging(false);callbacks.current.onEnd()},[]);(0,react.useEffect)(()=>endDrag,[endDrag]);const onPointerDown=(0,react.useCallback)(e=>{if(e.button!==0||capture.current!==null)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);capture.current={element:e.currentTarget,id:e.pointerId};origin.current=e.clientX;latest.current=e.clientX;callbacks.current.onStart();setDragging(true)},[]);const onPointerMove=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;latest.current=e.clientX;frame.current??=requestAnimationFrame(()=>{frame.current=null;callbacks.current.onDrag(latest.current-origin.current)})},[]);const onPointerUp=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;callbacks.current.onDrag(e.clientX-origin.current);endDrag()},[endDrag]);const onPointerCancel=(0,react.useCallback)(e=>{if(capture.current?.id===e.pointerId)endDrag()},[endDrag]);return(0,react_jsx_runtime.jsx)(\`div\`,{className:AppFrame_module_css_default.handle,style:{left:props.left},"data-side":props.side,"data-dragging":dragging||void 0,onPointerDown,onPointerMove,onPointerUp,onPointerCancel,onLostPointerCapture:onPointerCancel})}`;

const NEW_DRAG_HANDLE =
  `${SMOOTH_DRAG_MARKER}function DragHandle(props){const[dragging,setDragging]=(0,react.useState)(false);const origin=(0,react.useRef)(0);const latest=(0,react.useRef)(0);const clamped=(0,react.useRef)(0);const frame=(0,react.useRef)(null);const capture=(0,react.useRef)(null);const bounds=(0,react.useRef)({min:props.minDx??-1e5,max:props.maxDx??1e5});bounds.current={min:props.minDx??-1e5,max:props.maxDx??1e5};const callbacks=(0,react.useRef)({onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd});callbacks.current={onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd};const clampDx=d=>Math.max(bounds.current.min,Math.min(bounds.current.max,d));const endDrag=(0,react.useCallback)(()=>{const active=capture.current;if(active===null)return;capture.current=null;if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null}active.element.style.transform=\`\`;document.body.style.cursor=\`\`;document.body.style.userSelect=\`\`;if(active.element.hasPointerCapture(active.id))active.element.releasePointerCapture(active.id);setDragging(false);callbacks.current.onEnd()},[]);(0,react.useEffect)(()=>endDrag,[endDrag]);const onPointerDown=(0,react.useCallback)(e=>{if(e.button!==0||capture.current!==null)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);capture.current={element:e.currentTarget,id:e.pointerId};origin.current=e.clientX;latest.current=e.clientX;clamped.current=0;document.body.style.cursor=\`col-resize\`;document.body.style.userSelect=\`none\`;e.currentTarget.style.transform=\`translate3d(0px,0,0)\`;callbacks.current.onStart();setDragging(true)},[]);const onPointerMove=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;latest.current=e.clientX;frame.current??=requestAnimationFrame(()=>{frame.current=null;const active=capture.current;if(!active)return;const dx=clampDx(latest.current-origin.current);clamped.current=dx;active.element.style.transform=\`translate3d(\${dx}px,0,0)\`})},[]);const onPointerUp=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;const dx=clampDx(e.clientX-origin.current);endDrag();if(dx!==0)callbacks.current.onDrag(dx)},[endDrag]);const onPointerCancel=(0,react.useCallback)(e=>{if(capture.current?.id===e.pointerId)endDrag()},[endDrag]);return(0,react_jsx_runtime.jsx)(\`div\`,{className:AppFrame_module_css_default.handle,style:{left:props.left},"data-side":props.side,"data-dragging":dragging||void 0,onPointerDown,onPointerMove,onPointerUp,onPointerCancel,onLostPointerCapture:onPointerCancel})}`;

const OLD_HANDLES_JSX =
  `!drawer&&!centeredSidebar&&!sidebarCollapsed&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`sidebar\`,left:cols.sidebar,onStart:onSidebarStart,onDrag:onSidebarDrag,onEnd:onDragEnd}),layoutInfo.rightbarShown&&!layoutInfo.rightbarFullscreen&&normal.rightbar>0&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`rightbar\`,left:viewport-normal.rightbar,onStart:onRightbarStart,onDrag:onRightbarDrag,onEnd:onDragEnd})`;

const NEW_HANDLES_JSX =
  `!drawer&&!centeredSidebar&&!sidebarCollapsed&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`sidebar\`,left:cols.sidebar,minDx:264-cols.sidebar,maxDx:Math.min(420,Math.max(264,viewport-400-cols.rightbar))-cols.sidebar,onStart:onSidebarStart,onDrag:onSidebarDrag,onEnd:onDragEnd}),layoutInfo.rightbarShown&&!layoutInfo.rightbarFullscreen&&normal.rightbar>0&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`rightbar\`,left:viewport-normal.rightbar,minDx:normal.rightbar-Math.max(300,Math.min(viewport*RIGHTBAR_MAX_RATIO,viewport-cols.sidebar-400)),maxDx:normal.rightbar-300,onStart:onRightbarStart,onDrag:onRightbarDrag,onEnd:onDragEnd})`;

const OLD_LAYOUT_CSS_TAIL = `.pI_x6G_overlayLayer>*{pointer-events:auto}`;
const NEW_LAYOUT_CSS_TAIL =
  `.pI_x6G_overlayLayer>*{pointer-events:auto}` +
  `.pI_x6G_frame[data-dragging] .pI_x6G_centerCol,.pI_x6G_frame[data-dragging] .pI_x6G_rightbarCol,.pI_x6G_frame[data-dragging] .pI_x6G_sidebarCol,.pI_x6G_frame[data-dragging] iframe{pointer-events:none!important;user-select:none!important}` +
  `.pI_x6G_handle{will-change:transform}` +
  `.pI_x6G_handle::after{content:"";position:absolute;top:0;bottom:0;left:3px;width:2px;border-radius:1px;background:transparent;transition:background 120ms ease;pointer-events:none}` +
  `.pI_x6G_handle:hover::after{background:rgba(59,130,246,.45)}` +
  `.pI_x6G_handle[data-dragging]::after{background:#3b82f6;width:2.5px;left:2.75px;box-shadow:0 0 0 2px rgba(59,130,246,.2),0 0 12px rgba(59,130,246,.45)}`;

const OLD_CANVAS_RO =
  `(0,f.useLayoutEffect)(()=>{let e=u.current;if(!e)return;let t=()=>Y(t=>{let n=Math.round(e.clientWidth);return t===n?t:n});t();let n=new ResizeObserver(t);return n.observe(e),()=>n.disconnect()},[])`;

const NEW_CANVAS_RO =
  `${SMOOTH_DRAG_MARKER}(0,f.useLayoutEffect)(()=>{let e=u.current;if(!e)return;let tm=null,rf=null;let q=v=>v>=1150?1200:Math.max(280,Math.round(v/40)*40);let t=()=>Y(t=>{let n=q(e.clientWidth);return t===n?t:n});t();let n=new ResizeObserver(()=>{if(tm)clearTimeout(tm);tm=setTimeout(()=>{tm=null;if(rf)cancelAnimationFrame(rf);rf=requestAnimationFrame(()=>{rf=null;t()})},80)});return n.observe(e),()=>{n.disconnect();if(tm)clearTimeout(tm);if(rf)cancelAnimationFrame(rf)}},[])`;

const OLD_XC_CARD = `.xc-card { background: var(--xc-surface); border: 1px solid var(--xc-line); border-radius: var(--xc-radius); box-shadow: var(--xc-shadow) }`;
const NEW_XC_CARD = `.xc-card { background: var(--xc-surface); border: 1px solid var(--xc-line); border-radius: var(--xc-radius); box-shadow: var(--xc-shadow); contain: layout style }`;

const OLD_XC_GLASS = `.xc-glass { background: rgba(255,255,255,.72); backdrop-filter: blur(16px) saturate(1.5); -webkit-backdrop-filter: blur(16px) saturate(1.5); border: 1px solid rgba(255,255,255,.7); box-shadow: inset 0 1px 0 rgba(255,255,255,.8), var(--xc-shadow) }`;
const NEW_XC_GLASS = `.xc-glass { background: rgba(255,255,255,.88); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); border: 1px solid rgba(255,255,255,.78); box-shadow: inset 0 1px 0 rgba(255,255,255,.85), var(--xc-shadow) }`;

const OLD_XC_TL = `.xc-tl-item { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; gap: 8px; padding: 7px 4px; border-radius: 9px; position: relative; cursor: pointer; border: 0; background: none; text-align: left; width: 100% }`;
const NEW_XC_TL = `.xc-tl-item { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; gap: 8px; padding: 7px 4px; border-radius: 9px; position: relative; cursor: pointer; border: 0; background: none; text-align: left; width: 100%; content-visibility: auto; contain-intrinsic-size: auto 62px }`;

export function patchSmoothDragJs(src: string): { code: string; patched: boolean } {
  let out = src;
  let patched = false;
  if (out.includes(OLD_DRAG_HANDLE)) {
    out = out.replace(OLD_DRAG_HANDLE, NEW_DRAG_HANDLE);
    patched = true;
  }
  if (out.includes(OLD_HANDLES_JSX)) {
    out = out.replace(OLD_HANDLES_JSX, NEW_HANDLES_JSX);
    patched = true;
  }
  if (patched && out.includes(OLD_LAYOUT_CSS_TAIL) && !out.includes(".pI_x6G_handle[data-dragging]::after")) {
    out = out.replace(OLD_LAYOUT_CSS_TAIL, NEW_LAYOUT_CSS_TAIL);
  }
  if (out.includes(OLD_CANVAS_RO)) {
    out = out.replace(OLD_CANVAS_RO, NEW_CANVAS_RO);
    patched = true;
  }
  if (out.includes(OLD_XC_CARD)) {
    out = out.replace(OLD_XC_CARD, NEW_XC_CARD);
    patched = true;
  }
  if (out.includes(OLD_XC_GLASS)) {
    out = out.replace(OLD_XC_GLASS, NEW_XC_GLASS);
    patched = true;
  }
  if (out.includes(OLD_XC_TL)) {
    out = out.replace(OLD_XC_TL, NEW_XC_TL);
    patched = true;
  }
  return { code: out, patched };
}

export function shouldInspectPluginBundle(reqUrl: string | undefined): boolean {
  if (!reqUrl) return false;
  if (!reqUrl.startsWith("/plugins/?")) return false;
  return (
    reqUrl.includes("dsh-client-ui-layout") ||
    reqUrl.includes("study-execution-canvas") ||
    reqUrl.startsWith("/plugins/?%3F") ||
    reqUrl.startsWith("/plugins/??")
  );
}

// ── 以下为测试夹具追加的导出（非原文件内容）────────────────────────────────
// 原文件逐字节 frozen 自 commit 5b75e9c 的 services/spawner/src/proxy/smooth-drag-patch.ts
//（该实现已删除）。测试用它构造「旧实现一定会改写」的 bundle 字节并自证命中。
export const FIXTURE_ANCHORS = {
  dragHandle: OLD_DRAG_HANDLE,
  handlesJsx: OLD_HANDLES_JSX,
  layoutCssTail: OLD_LAYOUT_CSS_TAIL,
};
