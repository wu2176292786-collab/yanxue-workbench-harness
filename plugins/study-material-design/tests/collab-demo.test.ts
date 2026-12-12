import test from 'node:test'
import assert from 'node:assert/strict'

test('正式入口忽略旧演示开关，开发入口覆盖团队列表的七种场景', async () => {
  const globals = globalThis as any
  const load = (scenario: string) => import('../src/client/collab/apiClient.ts?' + scenario)
  try {
    globals.__STUDY_COLLAB_FIXTURE__ = true
    assert.equal((await load('production')).USE_FIXTURE, false)
    globals.__COLLAB_DEMO__ = true
    for (const scenario of ['ready', 'empty', 'error', 'expired', 'forbidden', 'offline', 'stale']) {
      globals.window = { setTimeout, location: { search: '?collab=' + scenario } }
      const { collabApi, FIXTURE_SCENARIO } = await load(scenario)
      assert.equal(FIXTURE_SCENARIO, scenario)
      if (scenario === 'empty') assert.deepEqual(await collabApi.listWorkspaces(), [])
      else if (['ready', 'stale', 'offline'].includes(scenario)) {
        assert.ok((await collabApi.listWorkspaces()).length > 0)
        if (scenario !== 'ready') await assert.rejects(collabApi.listWorkspaces(), /演示数据/)
      } else await assert.rejects(collabApi.listWorkspaces(), /演示数据/)
    }
  } finally {
    delete globals.window
    delete globals.__COLLAB_DEMO__
    delete globals.__STUDY_COLLAB_FIXTURE__
  }
})
