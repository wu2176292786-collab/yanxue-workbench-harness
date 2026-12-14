import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stageDiagnostics, type GeometryNode } from '../src/stage-diagnostics.ts'

test('只提示可能的文本碰撞、卡片越界与粗描边，不把底图当作卡片', () => {
  const n = (idx:number, o:Partial<GeometryNode>):GeometryNode =>
    ({idx, tag:'p:sp', xIn:1, yIn:1, wIn:1, hIn:.5, hasCoords:true, text:'', borderWidthPt:0, borderHex:'', fillHex:'', ...o})
  const nodes = [
    n(0,{xIn:0,yIn:0,wIn:10,hIn:5,fillHex:'FFFFFF'}),
    n(1,{wIn:3,hIn:2,fillHex:'E8F4EE'}),
    n(2,{xIn:2.5,wIn:2,text:'水生植物观察'}),
    n(3,{xIn:3,wIn:2,text:'同一片湿地'}),
    n(4,{xIn:9.8,wIn:2,text:'越界'}),
    n(5,{hIn:.01,borderWidthPt:1,borderHex:'101010'}),
    n(6,{hIn:.006}),
    n(7,{xIn:3,wIn:2,text:'02'}),
  ]
  const before = structuredClone(nodes)
  const hints = new Map(stageDiagnostics(nodes,{widthIn:10,heightIn:5}).map(x=>[x.idx,x.hints]))
  assert.equal(hints.has(0),false)
  assert.ok(hints.get(2)?.includes('与 #3 文本框可能重叠'))
  assert.ok(hints.get(2)?.includes('可能越过卡片 #1 右边界'))
  assert.ok(hints.get(4)?.includes('可能超出画布'))
  assert.deepEqual(hints.get(5),['细形状带粗描边'])
  assert.deepEqual(hints.get(6),['已是无描边细线'])
  assert.ok(!hints.get(3)?.some(x=>x.includes('#7 文本框')))
  assert.deepEqual(nodes,before)
})
