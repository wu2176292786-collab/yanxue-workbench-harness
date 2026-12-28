import test from 'node:test'
import assert from 'node:assert/strict'
import { createExpertWorkbench } from '../src/client/workbench.ts'

import { createCatalog } from '../src/host/catalog.ts'
const official = createCatalog().refresh().cards
const cards = () => official
const versionOf = (id: string) => official.find(card => card.id === id)!.version

function workspace(draft = '') {
  const chat = { project: '海河', draft, attachments: ['已确认方案.pdf'] }
  const screen = { panel: 'study-experts' as string | null, session: 'A' }
  const workbench = createExpertWorkbench({ cards,
    current: () => screen.session,
    input: (id: string) => {
      assert.equal(id, screen.session)
      return {
        state: { getSnapshot: () => chat },
        setDraft: (text: string) => { chat.draft = text },
        submit: () => assert.fail('召唤不能提交任务'),
      }
    },
    showChat: () => { screen.panel = null },
  })
  return { chat, screen, workbench }
}

test('从专家中心召唤手册设计师，回到项目原会话且保留手写草稿和附件', () => {
  const { chat, screen, workbench } = workspace('  先看目录。\n')
  workbench.summon('handbook-designer')
  assert.deepEqual(screen, { panel: null, session: 'A' })
  assert.deepEqual(chat, { project: '海河', draft: '  先看目录。\n', attachments: ['已确认方案.pdf'] })
  assert.equal(workbench.selected('A')?.name, '研学手册设计师')
})

test('空草稿只填一次可编辑推荐指令，移除后只清除未改动的推荐', () => {
  const { chat, workbench } = workspace()
  workbench.summon('handbook-designer')
  workbench.summon('handbook-designer')
  assert.equal(chat.draft, '根据已确认的方案，帮我设计一本学生研学手册。')
  workbench.remove('A')
  assert.equal(chat.draft, '')
  assert.equal(workbench.selected('A'), undefined)
})

test('切换只替换没编辑的推荐，移除不丢手改稿，另一会话不继承标签', () => {
  const { chat, workbench, screen } = workspace()
  workbench.summon('handbook-designer')
  workbench.summon('resource-coordinator')
  assert.equal(chat.draft, '核对场馆容量，安排车辆和分组轮转。')
  screen.session = 'B'
  assert.equal(workbench.selected('B'), undefined)
  assert.equal(workbench.selected('A')?.name, '研学资源计调师')
  screen.session = 'A'
  chat.draft = '只核对教师人数'
  workbench.remove('A')
  assert.equal(chat.draft, '只核对教师人数')
})

test('发送时保存专家标识和版本，切换不改变已发请求，移除恢复普通发送', () => {
  const { workbench } = workspace()
  workbench.summon('handbook-designer')
  const sent = workbench.submission('A')
  workbench.summon('resource-coordinator')
  assert.equal(sent, `study-expert/v1/A/handbook-designer/${versionOf('handbook-designer')}/`)
  assert.equal(workbench.submission('A'), `study-expert/v1/A/resource-coordinator/${versionOf('resource-coordinator')}/`)
  assert.equal(workbench.submission('B'), '')
  workbench.remove('A')
  assert.equal(workbench.submission('A'), '')
})

test('同一会话发送后重新手写相同文字，移除专家不能误删用户的草稿', () => {
  const {workbench, chat} = workspace()
  workbench.summon('handbook-designer')
  const text = chat.draft
  workbench.submission('A')
  chat.draft = ''
  chat.draft = text
  workbench.remove('A')
  assert.equal(chat.draft, '根据已确认的方案，帮我设计一本学生研学手册。')
})

test('没有当前对话时通过工作区的空白会话咨询，不关联项目，不覆盖该会话原稿', async () => {
  let panel = 'study-experts'
  let text = '先咨询，不归档'
  const wb = createExpertWorkbench({ cards,
    current: () => undefined,
    openBlank: async prepare => { prepare('blank'); panel = 'chat' },
    input: id => id === 'blank' ? {
      state: {getSnapshot: () => ({draft: text})}, setDraft(value) { text = value },
    } : undefined,
    showChat: () => assert.fail('应由新会话导航负责显示'),
  })
  await wb.summon('resource-coordinator')
  assert.equal(panel, 'chat')
  assert.equal(wb.selected('blank')?.name, '研学资源计调师')
  assert.equal(text, '先咨询，不归档')
})

test('手动改回推荐语原文时，用户编辑版本优先', () => {
  const {chat,workbench} = workspace()
  workbench.summon('handbook-designer')
  Object.assign(chat, { draftRev: 5 })
  workbench.remove('A')
  assert.equal(chat.draft, '根据已确认的方案，帮我设计一本学生研学手册。')
})

test('同一标签页恢复对话时记得选中的专家，移除后刷新不再带回，草稿不写入专家存储', () => {
  const entries = new Map<string,string>()
  const connect = () => createExpertWorkbench({ cards,
    current: () => 'A',
    input: () => ({state:{getSnapshot:()=>({draft:'未公开报价'})},setDraft:()=>assert.fail()}),
    showChat() {},
    storage: {
      getItem: key => entries.get(key) ?? null,
      setItem: (key,value) => { entries.set(key, value) },
      removeItem: key => { entries.delete(key) },
    },
  })
  connect().summon('handbook-designer')
  const restored = connect()
  assert.equal(restored.selected('A')?.name, '研学手册设计师')
  assert.equal(restored.selected('B'), undefined)
  assert.equal(restored.submission('A'), `study-expert/v1/A/handbook-designer/${versionOf('handbook-designer')}/`)
  assert.deepEqual([...entries.values()], ['handbook-designer'])
  restored.remove('A')
  assert.equal(connect().selected('A'), undefined)
})

test('请求未被接收时保留推荐语来源，换专家可替换未编辑的推荐并保留附件', () => {
  const { chat, workbench } = workspace()
  Object.assign(chat, { draftRev: 12 })
  workbench.summon('handbook-designer')
  workbench.submission('A')
  // Host rejection leaves the composer revision unchanged.
  workbench.summon('resource-coordinator')
  assert.equal(chat.draft, '核对场馆容量，安排车辆和分组轮转。')
  assert.deepEqual(chat.attachments, ['已确认方案.pdf'])
})

test('点击第三条示例仅填入选中的推荐，已写文本不变', () => {
  const {chat, workbench} = workspace()
  workbench.summon('cost-estimator', 2)
  assert.equal(chat.draft, '把内部测算整理成可给学校审核的报价草案。')
  chat.draft = '只算交通'
  workbench.summon('resource-coordinator', 1)
  assert.equal(chat.draft, '只算交通')
  assert.throws(() => workbench.summon('unknown'), /不可用/)
  assert.equal(workbench.selected('A')?.name, '研学资源计调师')
})

test('阶段交接只切换当前会话且保留用户修改过的草稿', () => {
  const { chat, screen, workbench } = workspace()
  workbench.summon('planning-designer')
  assert.ok(chat.draft)
  assert.equal(workbench.handoff('A', 'course-designer'), true)
  assert.equal(workbench.selected('A')?.id, 'course-designer')
  assert.equal(chat.draft, '')
  workbench.summon('course-designer')
  chat.draft += '保留这条问题'
  const before = chat.draft
  assert.equal(workbench.handoff('A', 'resource-coordinator'), false)
  assert.equal(workbench.selected('A')?.id, 'course-designer')
  assert.equal(chat.draft, before)
  assert.deepEqual(chat.attachments, ['已确认方案.pdf'])
  screen.session = 'B'
  assert.equal(workbench.handoff('A', 'resource-coordinator'), false)
  assert.equal(workbench.handoff('B', 'no-such-role'), false)
  assert.equal(workbench.selected('B'), undefined)
})

test('任务面板不会把岗位默认指令留在输入框或覆盖手写内容',()=>{
  const {chat,workbench}=workspace()
  workbench.summon('course-designer')
  assert.ok(chat.draft)
  workbench.summon('handbook-designer',0,undefined,true)
  assert.equal(chat.draft,'')
  chat.draft='保留我正在编辑的内容'
  workbench.summon('course-designer',0,undefined,true)
  assert.equal(chat.draft,'保留我正在编辑的内容')
})
