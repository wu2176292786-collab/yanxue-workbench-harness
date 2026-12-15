import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProjectNavigation, projectWorkspace } from '../src/client/session-focus.ts'

function setup() {
  const writes: [string, string | undefined][] = []
  const opened: [string, string | undefined][] = []
  const drafts = new Map([['old', '未发送的用户草稿']])
  const history: Record<string, string[]> = { p_a: ['old', 'shared'], p_b: ['shared'] }
  const state = { current: 'p_a' as string | null, changed: 0, created: 0 }
  const deps = {
    createSession: async () => `new-${++state.created}`,
    openSession(id: string, prompt?: string) {
      opened.push([id, prompt])
      if (prompt && !drafts.has(id)) drafts.set(id, prompt)
    },
    focus: async (project: string, session?: string) => {
      writes.push([project, session])
      state.current = project
    },
    read: async () => ({ links: history, projectId: state.current }),
    changed: () => { state.changed++ },
  }
  return { nav: createProjectNavigation(deps), deps, opened, state, drafts, writes }
}

test('新项目一次性绑定确切新会话，保留原草稿，不认领随后打开的对话', async () => {
  const { nav, writes, opened, state, drafts } = setup()
  await nav.openProject('p_new', '新行程')
  assert.deepEqual(writes, [['p_new', 'new-1']])
  assert.equal(state.changed, 1)
  assert.equal(opened[0]?.[0], 'new-1')
  assert.match(drafts.get('new-1')!, /新行程.*p_new/)
  assert.equal(drafts.get('old'), '未发送的用户草稿')
  await nav.syncSession('new-1')
  await nav.syncSession('old')
  assert.deepEqual(writes, [['p_new', 'new-1'], ['p_a', undefined]])
})

test('恢复和删除回退复用指定主会话，不覆盖草稿，不被历史多重关联带回旧项目', async () => {
  const { nav, state, writes, opened, drafts } = setup()
  await nav.openProject('p_b', '乙', 'shared')
  await nav.syncSession('shared')
  await nav.syncSession('shared')
  assert.equal(state.current, 'p_b')
  await nav.onCurrentDeleted(async () => ({ project: { projectId: 'p_a', name: '甲' }, sessionId: 'old' }))
  assert.deepEqual(writes, [['p_b', 'shared'], ['p_a', 'old']])
  assert.deepEqual(opened, [['shared', undefined], ['old', undefined]])
  assert.equal(drafts.get('old'), '未发送的用户草稿')
  assert.equal(state.created, 0)
  assert.equal(state.changed, 2)
})

test('删当前回退到无会话项目和删最后一项，各自进入独立新对话', async () => {
  const { nav, writes, opened, state } = setup()
  await nav.onCurrentDeleted(async () => ({ project: { projectId: 'p_empty', name: '空项目' } }))
  assert.match(opened[0]?.[1] ?? '', /p_empty/)
  state.current = null
  await nav.onCurrentDeleted(async () => ({ project: null }))
  assert.deepEqual(opened[1], ['new-2', undefined])
  assert.deepEqual(writes, [['p_empty', 'new-1']])
  assert.equal(state.changed, 2)
})

test('焦点写入失败可被新建调用方捕获，不打开错误项目；已删除的项目即使回退失败也刷新', async () => {
  const { nav, deps, opened, state } = setup()
  deps.focus = async () => { throw new Error('focus failed') }
  await assert.rejects(nav.openProject('p_new', '新行程'), /focus failed/)
  assert.equal(state.changed, 0)
  await assert.rejects(nav.onCurrentDeleted(async () => ({ project: { projectId: 'p_a', name: '甲' }, sessionId: 'old' })), /focus failed/)
  assert.equal(state.changed, 1)
  assert.deepEqual(opened, [])
})

test('迟到的历史查询和新会话创建结果不能接管后来的明确选择', async () => {
  const { nav, deps, writes, opened } = setup()
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof deps.read>>>()
  const blank = Promise.withResolvers<string>()
  deps.read = () => lookup.promise
  deps.createSession = () => blank.promise
  const stale = nav.syncSession('old')
  const creating = nav.openProject('p_c', '丙')
  await nav.openProject('p_b', '乙', 'shared')
  lookup.resolve({ links: { p_a: ['old'] }, projectId: 'p_c' })
  blank.resolve('stale-blank')
  await Promise.all([stale, creating])
  assert.deepEqual(writes, [['p_b', 'shared']])
  assert.deepEqual(opened, [['shared', undefined]])
})

test('手动导航取消旧的项目跳转，启动失败不会认领后续旧对话', async () => {
  const { nav, deps, writes, opened } = setup()
  const blank = Promise.withResolvers<string>()
  deps.createSession = () => blank.promise
  const creating = nav.openProject('p_c', '丙')
  nav.cancel()
  blank.resolve('stale-blank')
  await creating
  deps.createSession = async () => { throw new Error('create failed') }
  await assert.rejects(nav.openProject('p_c', '丙'), /create failed/)
  await nav.syncSession('shared')
  assert.deepEqual(writes, [['p_b', undefined]])
  assert.deepEqual(opened, [])
})

test('新会话使用当前会话所在工作区，无当前会话时使用最近的工作区', () => {
  const workspaces = [
    { workspaceId: 'a', sessionIds: ['old'], createdAt: '2026-01-01' },
    { workspaceId: 'b', sessionIds: ['recent'], createdAt: '2026-01-02' },
  ]
  const byId = { old: { updatedAt: 1000 }, recent: { updatedAt: 2000 } }
  assert.equal(projectWorkspace('old', workspaces, byId), 'a')
  assert.equal(projectWorkspace(undefined, workspaces, byId), 'b')
  assert.throws(() => projectWorkspace(undefined, [], {}), /工作区/)
})

test('删除后读取回退项目期间，手动切换对话优先', async () => {
  const { nav, opened, writes } = setup()
  const pending = Promise.withResolvers<{ project: null }>()
  const moving = nav.onCurrentDeleted(() => pending.promise)
  nav.cancel()
  pending.resolve({ project: null })
  await moving
  assert.deepEqual(writes, [])
  assert.deepEqual(opened, [])
})

test('切回旧对话时，等待已发出的焦点写入，最后选择的项目与对话一致', async () => {
  const { nav, deps, state, opened, writes } = setup()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const write = deps.focus
  deps.focus = async (id, session) => {
    if (id === 'p_b') { started.resolve(); await release.promise }
    await write(id, session)
  }
  const slow = nav.openProject('p_b', '乙', 'shared')
  await started.promise
  nav.cancel()
  const back = nav.syncSession('old')
  release.resolve()
  await Promise.all([slow, back])
  assert.equal(state.current, 'p_a')
  assert.deepEqual(writes, [['p_b', 'shared'], ['p_a', undefined]])
  assert.deepEqual(opened, [])
  assert.equal(state.changed, 1)
})
