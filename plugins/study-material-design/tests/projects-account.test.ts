import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('项目列表、操作菜单和详情不显示旧账号认领入口', () => {
  const page = readFileSync(new URL('../src/client/pages/Projects.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(page, /登录功能即将上线|未归属|认领|projectApi\.adopt/)
})

test('项目对话取最近有效主会话，无关联或会话已删除时新建', async () => {
  const { projectConversations } = await import('../src/client/session-focus.ts')
  const existing = { newest: {}, older: {}, child: { parentSessionId: 'older' }, child2: { parentId: 'newest' }, child3: { origin: 'subagent' } }
  assert.deepEqual(projectConversations(['deleted', 'child', 'child2', 'child3', 'newest', 'older'], existing), ['newest', 'older'])
  assert.equal(projectConversations(['deleted'], existing)[0], undefined)
  assert.equal(projectConversations(undefined, existing)[0], undefined)
})
