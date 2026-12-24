import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Pinned dsh-client-modules. Keep the host's graph order, URL ceiling, hashes,
// preloads, per-entry fallback and transport retry. Never replay a script here.
const upstream = '9bebbd54d4e5878d1202d1d33116b7569400a2f5b210b058a4dae71b91166c6a'
const digest = s => createHash('sha256').update(s).digest('hex')
const marker = '// yx-workbench boot v1 '
const anchor = 'function partitionComboRecords(records) {'
const injection = 'name: "__DSH_BOOT__",\n\t\tvalue: graph\n\t});'

// Single large modules cannot be subdivided at this boundary. Frequently
// updated product plugins should not invalidate other plugins' cached URLs.
export function partitionApplication(records, byURL) {
  const groups = []
  let group = []
  let bytes = 0
  function flush() {
    if (group.length) groups.push(...byURL(group))
    group = []
    bytes = 0
  }
  for (const record of records) {
    const size = record.bundle.byteLength
    const separate = /(?:^|\/)dsh-study-(?:photo-deck|radar|material-design|navigation)$/.test(record.entry.id)
    if (separate || bytes + size > 1024 * 1024) flush()
    group.push(record)
    bytes += size
    if (separate) flush()
  }
  flush()
  return groups
}

// Inlined by the server. Only watch actual application script loads, not
// preload hints. A failed batch can still arrive via the original row URLs.
export function showBootProgress() {
  const started = Date.now()
  const received = new Set()
  const failed = new Set()
  let batches, byId, urls, root, box, label, bar, button, timer
  function stop() {
    clearInterval(timer)
    document.removeEventListener('load', onScript, true)
    document.removeEventListener('error', onScript, true)
  }
  function onScript(event) {
    if (event.target?.tagName !== 'SCRIPT' || !event.target.src) return
    const url = event.target.src
    if (event.type === 'load') {
      received.add(url)
      failed.delete(url)
    } else failed.add(url)
    render()
  }
  function render() {
    const elapsed = Math.floor((Date.now() - started) / 1000)
    if (root && !root.isConnected) return stop()
    root ||= document.querySelector('[data-dsh-boot]')
    if (!root) {
      if (elapsed >= 90 || document.readyState === 'complete') stop()
      return
    }
    if (!batches) {
      const graph = globalThis.__DSH_BOOT__
      if (!graph?.batches || !graph.entries) return
      const absolute = path => new URL(path, document.baseURI).href
      byId = new Map(graph.entries.map(row => [row.id, absolute(row.url)]))
      batches = graph.batches.filter(b => b.phase === 'application').map(b => ({
        url: absolute(b.url), rows: b.entries.map(id => byId.get(id))
      }))
      urls = new Set(batches.flatMap(b => [b.url, ...b.rows]))
      if (!batches.length) return stop()
    }
    const spinner = root.querySelector('[data-dsh-boot-spinner]')
    const hint = spinner?.nextElementSibling
    if (!box) {
      box = document.createElement('div')
      box.dataset.yxBootProgress = ''
      box.style.cssText = 'display:grid;justify-items:center;gap:10px;max-width:86vw;color:var(--dsh-boot-label-secondary,#475569);font:13px/1.6 system-ui,sans-serif;text-align:center'
      label = document.createElement('span')
      label.setAttribute('role', 'status')
      const track = document.createElement('div')
      track.style.cssText = 'width:min(230px,78vw);height:5px;border-radius:8px;background:rgba(96,132,200,.18);overflow:hidden'
      bar = document.createElement('div')
      bar.style.cssText = 'height:100%;width:0;background:#3869dc;border-radius:inherit'
      track.append(bar)
      button = document.createElement('button')
      button.type = 'button'
      button.textContent = '重新加载'
      button.style.cssText = 'border:1px solid #8ba5d9;border-radius:8px;cursor:pointer;background:transparent;color:inherit;padding:7px 18px;font:inherit'
      button.addEventListener('click', () => {
        if (root.isConnected && box.isConnected && !button.hidden) location.reload()
      })
      box.append(label, track, button)
    }
    if (hint && box.parentElement !== hint) hint.replaceChildren(box)
    else if (!hint && !box.isConnected) root.firstElementChild?.append(box)
    const done = batches.filter(b => received.has(b.url) || b.rows.every(u => received.has(u))).length
    const slow = elapsed >= 8
    const interrupted = [...failed].some(u => urls.has(u))
    const status = !spinner ? '工作台加载失败' : done === batches.length ? '正在启动工作台'
      : interrupted ? '正在恢复插件加载' : '正在加载插件'
    const text = status + ' · ' + done + ' / ' + batches.length + ' 组' + (slow ? ' · 已等待 ' + elapsed + ' 秒' : '')
    if (label.textContent !== text) label.textContent = text
    bar.style.width = (done / batches.length * 100) + '%'
    button.hidden = !!spinner && !slow
  }
  document.addEventListener('load', onScript, true)
  document.addEventListener('error', onScript, true)
  timer = setInterval(render, 400)
}

export function patchPluginLoading(source) {
  const split = 'partitionComboRecords(application)'
  const applied = 'partitionApplication(application, partitionComboRecords)'
  const helper = partitionApplication.toString() + '\n'
  const instrument = '\n\trows.push({kind: "script", placement: "head", text: ' +
    JSON.stringify('(' + showBootProgress.toString() + ')()') + '});'
  if (source.startsWith(marker)) {
    const body = source.slice(source.indexOf('\n') + 1)
    if (source.startsWith(marker + digest(body) + '\n') && body.includes(instrument) &&
        body.includes(helper + anchor) && body.includes(applied)) return source
    throw new Error('插件加载补丁已变动，请重新构建')
  }
  if (digest(source) !== upstream || [anchor, split, injection].some(x => source.split(x).length !== 2))
    throw new Error('dsh-client-modules 版本与插件加载补丁不匹配')
  const body = source.replace(anchor, () => helper + anchor).replace(split, applied)
    .replace(injection, () => injection + instrument)
  return marker + digest(body) + '\n' + body
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  const input = readFileSync(file, 'utf8')
  const output = patchPluginLoading(input)
  if (input !== output) writeFileSync(file, output)
}
