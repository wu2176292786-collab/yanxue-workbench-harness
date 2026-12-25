import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DeskChoice } from '../src/client/desk/api.ts'
import { projectList } from '../src/client/desk/projectList.ts'

const choice = (projectId: string, name: string, deskUpdatedAt: number|null = null): DeskChoice => ({
  projectId, name, deskUpdatedAt, school: '实验中学', activityDate: '2027-04-16', location: '和平区',
  theme: null, audience: null, headcount: null, courses: [], brandColor: null, updatedAt: 0,
})

test('当前项目始终只出现一次，其后最多三项最近编辑，其余顺序不变', () => {
  const input = [choice('a','原稿',1), choice('b','未编辑'), choice('c','当前',8), choice('d','甲',3),
    choice('e','乙',2), choice('f','丙',4)]
  const original = structuredClone(input)
  const {rows} = projectList(input,'c','',false)
  assert.deepEqual(rows.map(r=>r.project.projectId),['c','f','d','e','a','b'])
  assert.deepEqual(rows.map(r=>r.group),['当前项目','最近编辑','最近编辑','最近编辑','其他项目','其他项目'])
  assert.deepEqual(input, original)
})

test('只收起明确带标记的名称。标记项目可展开、跨组搜索和直接作为当前项目', () => {
  const names = ['【上线验收 · 请勿交付】物料设计台','【A5 上线仿真】湿地观察','升级验收 · 湿地观察',
    '【生图仿真 1213】甲','南京科技馆 · 物料全尺寸测试营一日研学','水质测试与自然探索','建筑工程验收研学']
  const input = names.map((name,i)=>choice(String(i),name))
  const {rows,markedCount} = projectList(input,'0','',false)
  assert.equal(markedCount,4)
  assert.deepEqual(rows.map(r=>r.project.name),[names[0],...names.slice(-2)])
  assert.deepEqual(projectList(input,undefined,'',true).rows.map(r=>r.project.name), names)
  assert.deepEqual(projectList(input,undefined,'a５  湿地',false).rows.map(r=>r.project.name),[names[1]])
  assert.equal(projectList(input,'0','不存在',false).rows.length,0)
})

test('同名且同日项目编号可区分，日期、地点、学校和编号均可组合查找', () => {
  const input = [choice('P_A0123','海河研学'),choice('P_B0123','海河 研学')]
  const rows = projectList(input,undefined,'和平 实验 2027-04',false).rows
  assert.equal(rows.length,2)
  assert.deepEqual(rows.map(r=>r.suffix), ['A0123','B0123'])
  assert.equal(projectList(input,undefined,'b0123 海河',false).rows[0].project.projectId, 'P_B0123')
  assert.match(rows[0].meta,/实验中学 · 2027-04-16 · 和平区/)
})
