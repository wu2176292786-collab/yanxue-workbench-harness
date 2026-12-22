/**
 * 构建期补丁：dsh-client-ui-layout 的 120fps 零重排分栏拖拽修复。
 *
 * 这是 spawner 在线补丁 smooth-drag-patch.ts 的 canonical 构建期归属（2026-12-22 移植）：
 * 上游 dsh-client-ui-layout 各版本（0.2.3-alpha.3 / alpha.4 / 0.3.0-rc.4，逐一实读
 * npm 发布产物验证）都没有等价修复，升版本拿不到，所以按部署惯例做成构建期补丁。
 *
 * 根因（原在线补丁头注释）：
 *   DragHandle 在每次 pointermove rAF 都调用 actions.setRightbar/setSidebar，
 *   触发全屏 CSS Grid 重排 + 左侧对话 Virtualizer 重算 + 右侧 ReactFlow 重建 + iframe
 *   重绘（单帧 100–250ms）。
 *
 * 修复（与原在线补丁逐条相同，只保留 layout 三段；study-execution-canvas 侧的
 *   宽度量化分档、时间线卡片 content-visibility、玻璃面降糊、卡片 contain 四段
 *   已经在插件仓库源码里——plugins/study-execution-canvas/src/client/{styles.ts,
 *   ExecutionWorkspace.tsx}——构建产物自带，不再需要任何补丁）：
 *   1. DragHandle 拖拽期间仅在 GPU 合成线程以 transform: translate3d(clampedDx,0,0)
 *      移动高清引导线，拖拽期间对左右栏及 iframe 禁 pointer-events/user-select，
 *      松手瞬间单帧一次性提交精确宽度；
 *   2. 调用侧（handles jsx）传入 minDx/maxDx 钳制范围；
 *   3. CSS：拖拽中禁用重绘 + 手柄 will-change/高亮引导线。
 *
 * 与原在线补丁唯一的语义差异：在线补丁对旧容器「命中旧片段才改、不命中原样放行」，
 * 构建期补丁要求锚点精确命中一次，否则抛错让构建失败——版本漂移必须响，不能静默产出
 * 没有修复的镜像（与 patch-image-host.mjs 同一纪律）。
 *
 * CLI: node patch-smooth-drag.mjs <path-to-dsh-client-ui-layout/lib/client.js>（幂等，原地改写）。
 */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const SMOOTH_DRAG_MARKER = '/*yx-smooth-drag-v2*/'

function replaceOnce(source, anchor, replacement, label) {
  if (source.split(anchor).length !== 2) {
    throw new Error(`layout 版本与拖拽补丁不匹配（${label}）：锚点未命中或命中多次`)
  }
  return source.replace(anchor, () => replacement)
}

const OLD_DRAG_HANDLE =
  `function DragHandle(props){const[dragging,setDragging]=(0,react.useState)(false);const origin=(0,react.useRef)(0);const latest=(0,react.useRef)(0);const frame=(0,react.useRef)(null);const capture=(0,react.useRef)(null);const callbacks=(0,react.useRef)({onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd});callbacks.current={onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd};const endDrag=(0,react.useCallback)(()=>{const active=capture.current;if(active===null)return;capture.current=null;if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null}if(active.element.hasPointerCapture(active.id))active.element.releasePointerCapture(active.id);setDragging(false);callbacks.current.onEnd()},[]);(0,react.useEffect)(()=>endDrag,[endDrag]);const onPointerDown=(0,react.useCallback)(e=>{if(e.button!==0||capture.current!==null)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);capture.current={element:e.currentTarget,id:e.pointerId};origin.current=e.clientX;latest.current=e.clientX;callbacks.current.onStart();setDragging(true)},[]);const onPointerMove=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;latest.current=e.clientX;frame.current??=requestAnimationFrame(()=>{frame.current=null;callbacks.current.onDrag(latest.current-origin.current)})},[]);const onPointerUp=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;callbacks.current.onDrag(e.clientX-origin.current);endDrag()},[endDrag]);const onPointerCancel=(0,react.useCallback)(e=>{if(capture.current?.id===e.pointerId)endDrag()},[endDrag]);return(0,react_jsx_runtime.jsx)(\`div\`,{className:AppFrame_module_css_default.handle,style:{left:props.left},"data-side":props.side,"data-dragging":dragging||void 0,onPointerDown,onPointerMove,onPointerUp,onPointerCancel,onLostPointerCapture:onPointerCancel})}`

const NEW_DRAG_HANDLE =
  `${SMOOTH_DRAG_MARKER}function DragHandle(props){const[dragging,setDragging]=(0,react.useState)(false);const origin=(0,react.useRef)(0);const latest=(0,react.useRef)(0);const clamped=(0,react.useRef)(0);const frame=(0,react.useRef)(null);const capture=(0,react.useRef)(null);const bounds=(0,react.useRef)({min:props.minDx??-1e5,max:props.maxDx??1e5});bounds.current={min:props.minDx??-1e5,max:props.maxDx??1e5};const callbacks=(0,react.useRef)({onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd});callbacks.current={onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd};const clampDx=d=>Math.max(bounds.current.min,Math.min(bounds.current.max,d));const endDrag=(0,react.useCallback)(()=>{const active=capture.current;if(active===null)return;capture.current=null;if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null}active.element.style.transform=\`\`;document.body.style.cursor=\`\`;document.body.style.userSelect=\`\`;if(active.element.hasPointerCapture(active.id))active.element.releasePointerCapture(active.id);setDragging(false);callbacks.current.onEnd()},[]);(0,react.useEffect)(()=>endDrag,[endDrag]);const onPointerDown=(0,react.useCallback)(e=>{if(e.button!==0||capture.current!==null)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);capture.current={element:e.currentTarget,id:e.pointerId};origin.current=e.clientX;latest.current=e.clientX;clamped.current=0;document.body.style.cursor=\`col-resize\`;document.body.style.userSelect=\`none\`;e.currentTarget.style.transform=\`translate3d(0px,0,0)\`;callbacks.current.onStart();setDragging(true)},[]);const onPointerMove=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;latest.current=e.clientX;frame.current??=requestAnimationFrame(()=>{frame.current=null;const active=capture.current;if(!active)return;const dx=clampDx(latest.current-origin.current);clamped.current=dx;active.element.style.transform=\`translate3d(\${dx}px,0,0)\`})},[]);const onPointerUp=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;const dx=clampDx(e.clientX-origin.current);endDrag();if(dx!==0)callbacks.current.onDrag(dx)},[endDrag]);const onPointerCancel=(0,react.useCallback)(e=>{if(capture.current?.id===e.pointerId)endDrag()},[endDrag]);return(0,react_jsx_runtime.jsx)(\`div\`,{className:AppFrame_module_css_default.handle,style:{left:props.left},"data-side":props.side,"data-dragging":dragging||void 0,onPointerDown,onPointerMove,onPointerUp,onPointerCancel,onLostPointerCapture:onPointerCancel})}`

const OLD_HANDLES_JSX =
  `!drawer&&!centeredSidebar&&!sidebarCollapsed&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`sidebar\`,left:cols.sidebar,onStart:onSidebarStart,onDrag:onSidebarDrag,onEnd:onDragEnd}),layoutInfo.rightbarShown&&!layoutInfo.rightbarFullscreen&&normal.rightbar>0&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`rightbar\`,left:viewport-normal.rightbar,onStart:onRightbarStart,onDrag:onRightbarDrag,onEnd:onDragEnd})`

const NEW_HANDLES_JSX =
  `!drawer&&!centeredSidebar&&!sidebarCollapsed&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`sidebar\`,left:cols.sidebar,minDx:264-cols.sidebar,maxDx:Math.min(420,Math.max(264,viewport-400-cols.rightbar))-cols.sidebar,onStart:onSidebarStart,onDrag:onSidebarDrag,onEnd:onDragEnd}),layoutInfo.rightbarShown&&!layoutInfo.rightbarFullscreen&&normal.rightbar>0&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`rightbar\`,left:viewport-normal.rightbar,minDx:normal.rightbar-Math.max(300,Math.min(viewport*RIGHTBAR_MAX_RATIO,viewport-cols.sidebar-400)),maxDx:normal.rightbar-300,onStart:onRightbarStart,onDrag:onRightbarDrag,onEnd:onDragEnd})`

const OLD_LAYOUT_CSS_TAIL = `.pI_x6G_overlayLayer>*{pointer-events:auto}`
const NEW_LAYOUT_CSS_TAIL =
  `.pI_x6G_overlayLayer>*{pointer-events:auto}` +
  `.pI_x6G_frame[data-dragging] .pI_x6G_centerCol,.pI_x6G_frame[data-dragging] .pI_x6G_rightbarCol,.pI_x6G_frame[data-dragging] .pI_x6G_sidebarCol,.pI_x6G_frame[data-dragging] iframe{pointer-events:none!important;user-select:none!important}` +
  `.pI_x6G_handle{will-change:transform}` +
  `.pI_x6G_handle::after{content:"";position:absolute;top:0;bottom:0;left:3px;width:2px;border-radius:1px;background:transparent;transition:background 120ms ease;pointer-events:none}` +
  `.pI_x6G_handle:hover::after{background:rgba(59,130,246,.45)}` +
  `.pI_x6G_handle[data-dragging]::after{background:#3b82f6;width:2.5px;left:2.75px;box-shadow:0 0 0 2px rgba(59,130,246,.2),0 0 12px rgba(59,130,246,.45)}`

export function patchSmoothDragLayout(source) {
  if (source.includes(SMOOTH_DRAG_MARKER)) {
    // 幂等：已打过的完整产物原样返回；标记在但引导线 CSS 缺失视为漂移。
    if (!source.includes('.pI_x6G_handle[data-dragging]::after')) {
      throw new Error('layout 版本与拖拽补丁不匹配：有补丁标记但缺引导线 CSS，产物不完整')
    }
    return source
  }
  let out = replaceOnce(source, OLD_DRAG_HANDLE, NEW_DRAG_HANDLE, 'DragHandle')
  out = replaceOnce(out, OLD_HANDLES_JSX, NEW_HANDLES_JSX, 'handles-jsx')
  out = replaceOnce(out, OLD_LAYOUT_CSS_TAIL, NEW_LAYOUT_CSS_TAIL, 'css-tail')
  return out
}

// 入口判定两侧都取 realpath：脚本经符号链接调用时 import.meta.url 是真实路径而
// argv[1] 是链接路径，直接比较会静默不执行且 rc=0（评审 P3-1 实测）。解析失败、
// 不是入口、或执行中出错都必须非零退出，不许静默产出未修补的镜像。
function isDirectInvocation() {
  try {
    if (!process.argv[1]) return false
    const invoked = realpathSync(process.argv[1])
    const self = realpathSync(fileURLToPath(import.meta.url))
    return invoked === self
  } catch {
    return false
  }
}

if (process.argv[1] && isDirectInvocation()) {
  try {
    const target = process.argv[2]
    if (!target) {
      console.error('用法: node patch-smooth-drag.mjs <path-to-dsh-client-ui-layout/lib/client.js>')
      process.exit(2)
    }
    writeFileSync(target, patchSmoothDragLayout(readFileSync(target, 'utf8')))
  } catch (error) {
    console.error(`patch-smooth-drag 失败：${(error && error.message) || error}`)
    process.exit(1)
  }
}
