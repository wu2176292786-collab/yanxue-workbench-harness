import {test} from 'node:test'
import assert from 'node:assert/strict'
import {layout, switchTemplate, alignLayer, templates} from '../src/client/desk/layout.ts'
import type {DeskItem, Design} from '../src/client/desk/items.ts'

test('三种 A2 构图保持底图和文案，居中标题、长文溢出提示对应实际行框', () => {
  const item = {materialId:'poster', sizeIndex:3} as DeskItem
  const original: Design = {title:'山水之间',date:'五月初',activity:'博物课堂',background:{id:'a_cd',ownerId:'local',version:'1'}}
  const heights = new Set<number>()
  for (const template of templates) {
    const changed = switchTemplate(original,template.id)
    assert.equal(changed.title,'山水之间')
    assert.equal(changed.date,'五月初')
    assert.equal(changed.activity,'博物课堂')
    assert.deepEqual(changed.background,original.background)
    const {width, height, boxes} = layout(item,alignLayer(changed,'title','center'))
    assert.equal(width,1000)
    assert.ok(Math.abs(height - 1414.29) < 0.1)
    const title = boxes.find(b => b.layer==='title')!
    assert.equal(title.left + title.width/2,500)
    assert.ok(boxes.every(box=>!box.overflow))
    heights.add(title.top)
  }
  assert.ok(heights.size >= 3)
  const long = '观察候鸟与湿地'.repeat(20)
  const title = layout(item,{...original,title:long}).boxes.find(b=>b.layer==='title')!
  assert.ok(title.overflow)
  assert.equal(title.lines.map(l=>l.text).join(''),long)
})

test('四类画幅保留标题、活动、日期与标识，条幅标题居中，胸牌下半部留给占位信息', () => {
  for (const [materialId,sizeIndex] of [['poster',3],['banner',7],['badge',3],['handbook',0]] as const) {
    const item = {materialId,sizeIndex} as DeskItem
    for (const template of templates) {
      assert.ok(template.materials.includes(materialId))
      const {width,height,boxes} = layout(item,{template:template.id,title:'海河探索记',activity:'五年级研学实践',
        date:'2026.05.23',background:null,logo:{id:'a_cd',ownerId:'local',version:'1'}})
      assert.equal(boxes.length,4)
      assert.ok(boxes.every(b=>!b.overflow))
      if (materialId==='banner') {
        const title = boxes.find(b=>b.layer==='title')!
        assert.ok(Math.abs(width/height-800/70)<.001)
        assert.equal(title.left+title.width/2,width/2)
        assert.equal(title.lines.length,1)
      }
      if (materialId==='badge') assert.ok(boxes.every(b=>b.top+b.height<height*.5))
    }
  }
})
