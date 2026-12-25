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

import {transfer} from '../src/client/desk/transfer.ts'
test('单独套用主视觉配色不移动标题、日期或活动名，不改变字体和字号',()=>{
  const design:Design={title:'原题',activity:'原活动',date:'2027-05-15',background:null,template:'ridge'}
  const item={materialId:'poster',sizeIndex:3,versions:[{design}]} as DeskItem
  const source={template:'folio',title:'新题',background:null,palette:['#111111','#222222','#eeeeee']} as Design
  const next=transfer(item,source,['palette'])
  assert.equal(next.template,'ridge')
  assert.equal(next.title,'原题')
  const layers=layout(item,next).boxes
  assert.deepEqual(layers.map(b=>b.style.color),['#111111','#222222','#111111'])
  assert.equal(layers[0]!.style.x,8)
  const geometry=(d:Design)=>layout(item,d).boxes.map(({style:{color,...rest}})=>rest)
  assert.deepEqual(geometry(next),geometry(design))
})

test('海报长标题自动均分两行，不让末字单独成行，缩小后排回一行',()=>{
  const item = {materialId:'poster',sizeIndex:0} as DeskItem
  const design:Design = {title:'沿着海河读天津',background:null}
  const rows = (d:Design)=>layout(item,d).boxes[0]!.lines.map(line=>line.text)
  assert.deepEqual(rows(design),['沿着海河','读天津'])
  assert.deepEqual(rows({...design,title:'沿着海河\n读天津'}),['沿着海河','读天津'])
  assert.deepEqual(rows({...design,title:'沿着\n海河读天津'}),['沿着','海河读天津'])
  assert.deepEqual(rows({...design,template:'orbit'}),['沿着海河读天津'])
})

test('七字主标题配上副标题和正文，四种成品的默认排版不与日期、活动名和标识重叠',()=>{
  for (const [materialId,sizeIndex] of [['poster',0],['poster',3],['poster',6],['banner',7],['badge',3],['handbook',0]] as const) {
    const item = {materialId,sizeIndex} as DeskItem
    for (const template of templates) {
      const {boxes} = layout(item,{template:template.id,title:'沿着海河读天津',subtitle:'城市与水',body:'观察桥梁结构，记录水位。',activity:'阳光小学 · 湿地探索营',
        date:'2027-05-15',background:null,logo:{id:'a_cd',ownerId:'local',version:'1'}})
      assert.equal(boxes.length,6)
      for (const [i,a] of boxes.entries()) {
        assert(!a.overflow)
        for (const b of boxes.slice(i+1)) {
          assert(a.left+a.width<=b.left || b.left+b.width<=a.left ||
            a.top+a.height<=b.top || b.top+b.height<=a.top,
            [materialId,sizeIndex,template.id,a.layer,b.layer].join(' '))
        }
      }
    }
  }
})
