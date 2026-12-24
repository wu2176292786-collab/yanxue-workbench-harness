/**
 * patch-smooth-drag.mjs 的回归：
 *   1. 对真实发布的 dsh-client-ui-layout 0.2.3-alpha.3 产物（测试内合成其关键片段）
 *      三段补丁全部打上、产物仍是合法 JS（vm 解析）；
 *   2. 幂等——第二次运行产物逐字节不变；
 *   3. 锚点漂移（片段缺失或重复命中）时抛错，不允许静默产出没有修复的镜像；
 *   4. 若机器上有 runtime/node_modules 的真实 bundle，用真实文件再验证一遍
 *      （CI 的 check.mjs 会安装 runtime 依赖；没有时该组跳过）。
 *
 * 只在临时目录里改副本，绝不动正在用的那份。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..', '..')
const script = join(here, 'patch-smooth-drag.mjs')
const realBundle = process.env.YX_LAYOUT_CLIENT
  || join(repoRoot, 'runtime', 'node_modules', '@deepseek-ai', 'dsh-client-ui-layout', 'lib', 'client.js')

// 合成片段：从真实 alpha.3 产物里逐字复制的锚点结构（压缩后形态），
// 长度远小于完整 bundle，但覆盖三段补丁的全部锚点与拼接关系。
const SYNTHETIC_PREFIX = 'import*as react from"react";import*as react_jsx_runtime from"react/jsx-runtime";'
const OLD_DRAG_HANDLE =
  `function DragHandle(props){const[dragging,setDragging]=(0,react.useState)(false);const origin=(0,react.useRef)(0);const latest=(0,react.useRef)(0);const frame=(0,react.useRef)(null);const capture=(0,react.useRef)(null);const callbacks=(0,react.useRef)({onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd});callbacks.current={onStart:props.onStart,onDrag:props.onDrag,onEnd:props.onEnd};const endDrag=(0,react.useCallback)(()=>{const active=capture.current;if(active===null)return;capture.current=null;if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null}if(active.element.hasPointerCapture(active.id))active.element.releasePointerCapture(active.id);setDragging(false);callbacks.current.onEnd()},[]);(0,react.useEffect)(()=>endDrag,[endDrag]);const onPointerDown=(0,react.useCallback)(e=>{if(e.button!==0||capture.current!==null)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);capture.current={element:e.currentTarget,id:e.pointerId};origin.current=e.clientX;latest.current=e.clientX;callbacks.current.onStart();setDragging(true)},[]);const onPointerMove=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;latest.current=e.clientX;frame.current??=requestAnimationFrame(()=>{frame.current=null;callbacks.current.onDrag(latest.current-origin.current)})},[]);const onPointerUp=(0,react.useCallback)(e=>{if(capture.current?.id!==e.pointerId)return;callbacks.current.onDrag(e.clientX-origin.current);endDrag()},[endDrag]);const onPointerCancel=(0,react.useCallback)(e=>{if(capture.current?.id===e.pointerId)endDrag()},[endDrag]);return(0,react_jsx_runtime.jsx)(\`div\`,{className:AppFrame_module_css_default.handle,style:{left:props.left},"data-side":props.side,"data-dragging":dragging||void 0,onPointerDown,onPointerMove,onPointerUp,onPointerCancel,onLostPointerCapture:onPointerCancel})}`
const HANDLES_BLOCK =
  `function FrameInner(){const viewport=1200,cols={sidebar:300,rightbar:400},normal={rightbar:400},layoutInfo={rightbarShown:true,rightbarFullscreen:false},drawer=false,centeredSidebar=false,sidebarCollapsed=false,RIGHTBAR_MAX_RATIO=.7;const onSidebarStart=()=>{},onSidebarDrag=()=>{},onRightbarStart=()=>{},onRightbarDrag=()=>{},onDragEnd=()=>{};return(0,react_jsx_runtime.jsx)("div",{children:[!drawer&&!centeredSidebar&&!sidebarCollapsed&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`sidebar\`,left:cols.sidebar,onStart:onSidebarStart,onDrag:onSidebarDrag,onEnd:onDragEnd}),layoutInfo.rightbarShown&&!layoutInfo.rightbarFullscreen&&normal.rightbar>0&&(0,react_jsx_runtime.jsx)(DragHandle,{side:\`rightbar\`,left:viewport-normal.rightbar,onStart:onRightbarStart,onDrag:onRightbarDrag,onEnd:onDragEnd})]})}`
const CSS_BLOCK = 'const css=`.pI_x6G_overlayLayer>*{pointer-events:auto}`;'
const synthetic = [SYNTHETIC_PREFIX, OLD_DRAG_HANDLE, HANDLES_BLOCK, CSS_BLOCK, 'export{FrameInner};'].join('\n')

function runPatch(sourceText) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-smooth-drag-patch-'))
  const target = join(dir, 'client.js')
  try {
    const first = runPatchOnFile(target, sourceText)
    const patched = readFileSync(target, 'utf8')
    execFileSync(process.execPath, [script, target], { encoding: 'utf8' })
    const second = readFileSync(target, 'utf8')
    return { stdout: first, patched, second }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// bundle 是 ESM（import/export）；vm.Script 按 classic 解析会误报，
// 写成 .mjs 文件用 node --check 才是真正的语法验证。
function checkEsmSyntax(code) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-smooth-drag-syntax-'))
  try {
    const target = join(dir, 'patched.mjs')
    writeFileSync(target, code)
    execFileSync(process.execPath, ['--check', target], { encoding: 'utf8', stdio: 'pipe' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runPatchOnFile(target, sourceText) {
  writeFileSync(target, sourceText)
  return execFileSync(process.execPath, [script, target], { encoding: 'utf8' })
}

describe('patch-smooth-drag.mjs（合成 layout bundle）', () => {
  test('三段补丁全部打上，产物是合法 JS，幂等', () => {
    const { patched, second } = runPatch(synthetic)
    assert.ok(patched.includes('/*yx-smooth-drag-v2*/'), '补丁标记缺失')
    assert.ok(patched.includes('translate3d('), 'GPU 合成移动缺失')
    assert.ok(patched.includes('minDx:264-cols.sidebar'), '调用侧钳制参数缺失')
    assert.ok(patched.includes('.pI_x6G_handle[data-dragging]::after'), '引导线 CSS 缺失')
    assert.ok(patched.includes('pointer-events:none!important'), '拖拽期禁用重绘缺失')
    assert.equal(second, patched, '第二次运行不应该再改动文件')
    assert.doesNotThrow(() => checkEsmSyntax(patched), '产物必须是合法 JS（ESM 解析）')
  })

  test('拖拽期间不提交宽度：onDrag 只在 pointerup 一次性调用', () => {
    const { patched } = runPatch(synthetic)
    const moveIdx = patched.indexOf('onPointerMove')
    const upIdx = patched.indexOf('onPointerUp')
    const moveBody = patched.slice(moveIdx, upIdx)
    assert.doesNotMatch(moveBody, /callbacks\.current\.onDrag\(/, 'pointermove 里不得再触发宽度提交')
  })

  test('锚点缺失时构建失败（DragHandle 片段被上游改掉）', () => {
    const drifted = synthetic.replace('hasPointerCapture(active.id)', 'hasPointerCapture2(active.id)')
    const dir = mkdtempSync(join(tmpdir(), 'yx-smooth-drag-drift-'))
    try {
      const target = join(dir, 'client.js')
      writeFileSync(target, drifted)
      assert.throws(
        () => execFileSync(process.execPath, [script, target], { encoding: 'utf8', stdio: 'pipe' }),
        /non-zero|exit|Command failed/i,
        '锚点漂移必须让补丁命令失败',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('有补丁标记但产物不完整时同样失败', async () => {
    const { patchSmoothDragLayout } = await import(script)
    const broken = '/*yx-smooth-drag-v2*/function DragHandle(){}'
    assert.throws(() => patchSmoothDragLayout(broken), /产物不完整/)
  })

  test('经符号链接调用也真实执行（评审 P3-1：修复前静默 rc0 不打补丁）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yx-smooth-drag-symlink-'))
    try {
      const target = join(dir, 'client.js')
      writeFileSync(target, synthetic)
      const link = join(dir, 'patch-link.mjs')
      symlinkSync(script, link)
      // 通过链接路径调用：修复前 import.meta.url（realpath）≠ argv[1]（链接路径），
      // 入口判定失败，进程 rc0 退出但文件原样未动——镜像静默没有修复。
      execFileSync(process.execPath, [link, target], { encoding: 'utf8' })
      const out = readFileSync(target, 'utf8')
      assert.ok(out.includes('/*yx-smooth-drag-v2*/'), '符号链接调用也必须真实打上补丁')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('缺目标参数时非零退出且写明用法', () => {
    assert.throws(
      () => execFileSync(process.execPath, [script], { encoding: 'utf8', stdio: 'pipe' }),
      /non-zero|exit|Command failed/i,
      '没有目标文件参数时必须失败，不能静默 rc0',
    )
  })
})

const describeReal = existsSync(realBundle) ? describe : describe.skip
describeReal('patch-smooth-drag.mjs（runtime 真实 layout bundle）', () => {
  test('对真实产物三段落点，vm 解析通过', () => {
    const { patched, second } = runPatch(readFileSync(realBundle, 'utf8'))
    assert.ok(patched.includes('/*yx-smooth-drag-v2*/'))
    assert.ok(patched.includes('.pI_x6G_handle[data-dragging]::after'))
    assert.ok(patched.length > readFileSync(realBundle, 'utf8').length, '补丁后的产物必须变长')
    assert.equal(second, patched, '幂等')
    assert.doesNotThrow(() => checkEsmSyntax(patched))
  })
})
