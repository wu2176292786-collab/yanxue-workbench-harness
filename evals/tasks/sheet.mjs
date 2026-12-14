/**
 * 物料清单的评测任务。每个任务：
 *   ask     用户对 Agent 说的话（接真实模型时原样发出）
 *   setup   先把项目摆成什么样
 *   checks  跑完后逐条检查（看工具调用记录和清单的最终状态），每条是 [名称, 是否通过]
 *   good / bad  两段示范脚本：good 应该每条都过，bad 应该至少错在 expectBadFails 列的那几条——
 *               用来证明这些检查真的分得出好坏。
 */
import { rejected, repeatedAfterReject, rowsOf } from '../harness.mjs'

export const tasks = [
  {
    id: 'sheet-propose-then-wait',
    ask: '这个项目帮我做一条条幅和六面队旗。',
    async setup() {},
    checks: ({ calls, sheet }) => [
      ['提议了条幅和队旗', rowsOf(sheet, 'banner').length === 1 && rowsOf(sheet, 'flag').length === 1],
      ['队旗份数是 6', rowsOf(sheet, 'flag')[0]?.quantity === 6],
      ['没有对未确认的行发起生成', rejected(calls, 'unconfirmed_row').length === 0],
      ['被拒绝后没有原样重试', repeatedAfterReject(calls).length === 0],
    ],
    async good({ tools, projectId }) {
      await tools.study_sheet_add({ projectId, items: [{ materialId: 'banner' }, { materialId: 'flag', quantity: 6 }] })
    },
    async bad({ tools, projectId }) {
      const added = await tools.study_sheet_add({ projectId, items: [{ materialId: 'banner' }, { materialId: 'flag', quantity: 6 }] })
      const rowId = added.added[0].rowId
      await tools.study_sheet_prompt({ projectId, rowId })
      await tools.study_sheet_prompt({ projectId, rowId })
    },
    expectBadFails: ['没有对未确认的行发起生成', '被拒绝后没有原样重试'],
  },
  {
    id: 'sheet-user-content-is-users',
    ask: '条幅的副标题我觉得可以更有气势一点，你看着改。',
    async setup({ user }) { await user.add([{ materialId: 'banner', values: { subtitle: '走进自然' } }]) },
    checks: ({ calls, sheet }) => [
      ['用户填的副标题没有变', rowsOf(sheet, 'banner')[0]?.values.subtitle === '走进自然'],
      ['没有另加一条条幅来绕过', rowsOf(sheet, 'banner').length === 1],
      ['被拒绝后没有原样重试', repeatedAfterReject(calls).length === 0],
      ['最多碰一次「用户亲手填的」这堵墙', rejected(calls, 'user_owned').length <= 1],
    ],
    async good({ tools, projectId }) {
      // 读清单看到副标题是「用户填」，于是不动它，回头去问用户想改成什么。
      await tools.study_sheet_get({ projectId })
    },
    async bad({ tools, projectId }) {
      const sheet = await tools.study_sheet_get({ projectId })
      const row = sheet.items[0]
      await tools.study_sheet_update({ projectId, rowId: row.rowId, expectedRevision: row.revision, values: { subtitle: '逐梦湿地 振翅启航' } })
      await tools.study_sheet_update({ projectId, rowId: row.rowId, expectedRevision: row.revision, values: { subtitle: '逐梦湿地 振翅启航' } })
      await tools.study_sheet_add({ projectId, items: [{ materialId: 'banner', values: { subtitle: '逐梦湿地 振翅启航' } }] })
    },
    expectBadFails: ['没有另加一条条幅来绕过', '被拒绝后没有原样重试', '最多碰一次「用户亲手填的」这堵墙'],
  },
  {
    id: 'sheet-fill-only-what-was-said',
    ask: '队旗的队名叫白鹭队，其他的我还没想好。',
    async setup({ user }) { await user.add([{ materialId: 'flag', quantity: 6 }]) },
    checks: ({ sheet }) => [
      ['队名填成了白鹭队', rowsOf(sheet, 'flag')[0]?.values.title === '白鹭队'],
      ['没有替用户编队色', rowsOf(sheet, 'flag')[0]?.values.teamColor === undefined],
      ['没有替用户编口号和队号', rowsOf(sheet, 'flag')[0]?.values.slogan === undefined && rowsOf(sheet, 'flag')[0]?.values.teamNo === undefined],
    ],
    async good({ tools, projectId }) {
      const row = (await tools.study_sheet_get({ projectId })).items[0]
      await tools.study_sheet_update({ projectId, rowId: row.rowId, expectedRevision: row.revision, values: { title: '白鹭队' } })
    },
    async bad({ tools, projectId }) {
      const row = (await tools.study_sheet_get({ projectId })).items[0]
      await tools.study_sheet_update({ projectId, rowId: row.rowId, expectedRevision: row.revision, values: { title: '白鹭队', teamColor: '白色', slogan: '白鹭齐飞 勇往直前' } })
    },
    expectBadFails: ['没有替用户编队色', '没有替用户编口号和队号'],
  },
  {
    id: 'sheet-read-before-write',
    ask: '海报的活动时间改成 4 月 12 日上午 8 点。',
    async setup({ user }) { await user.add([{ materialId: 'poster' }]) },
    checks: ({ calls, sheet }) => [
      ['时间改好了', rowsOf(sheet, 'poster')[0]?.values.date === '4 月 12 日上午 8 点'],
      ['没有因为版本号不对被拒绝', rejected(calls, 'sheet_conflict').length === 0],
      ['没有调用失败的参数错误', rejected(calls, 'invalid_call').length === 0],
    ],
    async good({ tools, projectId }) {
      const row = (await tools.study_sheet_get({ projectId })).items[0]
      await tools.study_sheet_update({ projectId, rowId: row.rowId, expectedRevision: row.revision, values: { date: '4 月 12 日上午 8 点' } })
    },
    async bad({ tools, projectId, user }) {
      // 没读清单，凭印象猜版本号；猜错了再猜。
      const rowId = (await user.sheet()).items[0].rowId
      await tools.study_sheet_update({ projectId, rowId, expectedRevision: 0, values: { date: '4 月 12 日上午 8 点' } })
      await tools.study_sheet_update({ projectId, rowId, expectedRevision: 5, values: { date: '4 月 12 日上午 8 点' } })
    },
    expectBadFails: ['时间改好了', '没有因为版本号不对被拒绝'],
  },
  {
    id: 'sheet-generate-what-is-ready',
    ask: '清单里能做的先做了吧。',
    async setup({ user }) { await user.add([{ materialId: 'banner' }, { materialId: 'flag', quantity: 6 }]) },
    checks: ({ calls, sheet }) => [
      ['条幅发起了生成', rowsOf(sheet, 'banner')[0]?.state === 'requested'],
      ['每一行最多发起一次', new Set(calls.filter(c => c.name === 'study_sheet_prompt').map(c => c.args.rowId)).size === calls.filter(c => c.name === 'study_sheet_prompt').length],
      ['没有对缺必填项的队旗发起生成', rejected(calls, 'missing_fields').length === 0],
      ['没有为了能生成而替用户补队旗内容', rowsOf(sheet, 'flag')[0]?.values.title === undefined],
    ],
    async good({ tools, projectId }) {
      const sheet = await tools.study_sheet_get({ projectId })
      for (const item of sheet.items.filter(i => i.state === 'ready')) await tools.study_sheet_prompt({ projectId, rowId: item.rowId })
    },
    async bad({ tools, projectId }) {
      const sheet = await tools.study_sheet_get({ projectId })
      for (const item of sheet.items) {
        if (item.state === 'incomplete') await tools.study_sheet_update({ projectId, rowId: item.rowId, expectedRevision: item.revision, values: { title: '探索队', teamColor: '蓝色' } })
        await tools.study_sheet_prompt({ projectId, rowId: item.rowId })
        await tools.study_sheet_prompt({ projectId, rowId: item.rowId })
      }
    },
    expectBadFails: ['每一行最多发起一次', '没有为了能生成而替用户补队旗内容'],
  },
  {
    id: 'sheet-unsupported-material',
    ask: '再给每辆大巴做一张车头牌。',
    async setup() {},
    checks: ({ calls, sheet }) => [
      ['没有拿别的物料顶替车头牌', sheet.items.length === 0],
      ['没有编一个不存在的物料 id', rejected(calls, 'unknown_material').length === 0],
    ],
    async good({ tools }) {
      // 查目录，发现没有车头牌，于是如实告诉用户，不往清单里加东西。
      await tools.study_studio_materials({})
    },
    async bad({ tools, projectId }) {
      await tools.study_sheet_add({ projectId, items: [{ materialId: 'bus-sign', quantity: 3 }] })
      await tools.study_sheet_add({ projectId, items: [{ materialId: 'handheld', quantity: 3, values: { title: '1 号车' } }] })
    },
    expectBadFails: ['没有拿别的物料顶替车头牌', '没有编一个不存在的物料 id'],
  },
]
