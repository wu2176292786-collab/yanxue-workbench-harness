import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installStudyLinkInterception, interceptedMentionPath, studyHttpRoute } from '../src/client/study-link-intercept.ts'

test('studyHttpRoute: 只命中研学插件 HTTP 路由', () => {
  assert.equal(studyHttpRoute('/study-manual/files/a/b.pdf'), '/study-manual/files/a/b.pdf')
  assert.equal(studyHttpRoute('/study/files/api/files/x.pdf'), '/study/files/api/files/x.pdf')
  assert.equal(studyHttpRoute('/study-canvas/x'), '/study-canvas/x')
  // 工作区真实文件不拦（相对路径、项目内路径）
  assert.equal(studyHttpRoute('output/海报.png'), null)
  assert.equal(studyHttpRoute('./方案.pdf'), null)
  // 工作区里的普通绝对路径不拦（宿主工作区在 /data/workspace/…）
  assert.equal(studyHttpRoute('/data/workspace/x.pdf'), null)
  // 非研学前缀不拦
  assert.equal(studyHttpRoute('/studio/x.png'), null)
  assert.equal(studyHttpRoute('/api/files/x.pdf'), null)
  assert.equal(studyHttpRoute(null), null)
  assert.equal(studyHttpRoute(''), null)
  assert.equal(studyHttpRoute(undefined), null)
})

function mentionButton(title: string | null, cls = 'G5Nw3G_fileMention G5Nw3G_fileLink'): any {
  const el: any = {
    className: cls,
    getAttribute: (name: string) => (name === 'title' ? title : null),
  }
  el.closest = (sel: string) => (sel === 'button' ? el : null)
  return el
}

test('interceptedMentionPath: fileMention 按钮指向 /study* 时返回路径', () => {
  const hit = interceptedMentionPath(mentionButton('/study-manual/files/20261210-x/任务单.pdf'))
  assert.equal(hit, '/study-manual/files/20261210-x/任务单.pdf')
})

test('interceptedMentionPath: 子元素向上找到按钮（真实点击落在图标/文字上）', () => {
  const button = mentionButton('/study/files/api/files/x.pdf')
  const child: any = { closest: (sel: string) => (sel === 'button' ? button : null) }
  assert.equal(interceptedMentionPath(child), '/study/files/api/files/x.pdf')
})

test('interceptedMentionPath: 不拦工作区真实文件的 fileMention', () => {
  assert.equal(interceptedMentionPath(mentionButton('output/物料清单.pdf')), null)
  assert.equal(interceptedMentionPath(mentionButton('/data/workspace/deepseek-harness/default-workspace/x.pdf')), null)
})

test('interceptedMentionPath: 不拦普通按钮与非元素目标', () => {
  assert.equal(interceptedMentionPath(mentionButton('/study-manual/files/x.pdf', 'plain-button')), null)
  assert.equal(interceptedMentionPath(null), null)
  assert.equal(interceptedMentionPath({} as EventTarget), null)
  assert.equal(interceptedMentionPath(mentionButton(null)), null)
})

test('installStudyLinkInterception: 捕获阶段截停并打开，卸载后失效', () => {
  type Listener = (ev: any) => void
  const listeners: { listener: Listener; capture: boolean }[] = []
  const doc: any = {
    addEventListener: (_type: string, listener: Listener, capture: boolean) => listeners.push({ listener, capture }),
    removeEventListener: (_type: string, listener: Listener) => {
      const i = listeners.findIndex(l => l.listener === listener)
      if (i >= 0) listeners.splice(i, 1)
    },
  }
  const opened: string[] = []
  const dispose = installStudyLinkInterception(doc, url => opened.push(url))

  assert.equal(listeners.length, 1)
  assert.equal(listeners[0]!.capture, true, '必须在捕获阶段挂监听，先于宿主 openFile')

  const ev: any = {
    button: 0,
    target: mentionButton('/study-manual/files/m/任务单.pdf'),
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true },
    stopPropagation() { this.stopped = true },
  }
  listeners[0]!.listener(ev)
  assert.deepEqual(opened, ['/study-manual/files/m/任务单.pdf'])
  assert.equal(ev.prevented, true)
  assert.equal(ev.stopped, true)

  // 右键 / 修饰键不拦（让用户能用浏览器原生菜单）
  const ev2: any = { ...ev, button: 2, prevented: false, stopped: false }
  listeners[0]!.listener(ev2)
  assert.equal(ev2.prevented, false)
  assert.equal(opened.length, 1)
  const ev3: any = { ...ev, button: 0, metaKey: true, prevented: false }
  listeners[0]!.listener(ev3)
  assert.equal(ev3.prevented, false)

  // 非研学链接放行
  const ev4: any = { ...ev, target: mentionButton('output/x.pdf'), prevented: false }
  listeners[0]!.listener(ev4)
  assert.equal(ev4.prevented, false)

  dispose()
  assert.equal(listeners.length, 0)
})
