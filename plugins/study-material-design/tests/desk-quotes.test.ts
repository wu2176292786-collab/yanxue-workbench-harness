import assert from 'node:assert/strict'
import {test} from 'node:test'
import {incompatible} from '../src/client/desk/quotes.ts'

test('改画幅和参考需求解释不兼容，保持手选项',()=>{
  const ink={id:'ink',name:'墨线',reference:false,maxRatio:1,price:2}
  assert.equal(incompatible(ink,0.7,false),'')
  assert.match(incompatible(ink,1.5,false),/画幅/)
  assert.match(incompatible(ink,0.7,true),/参考图/)
  assert.match(incompatible({...ink,price:null},0.7,false),/报价/)
  assert.equal(ink.id,'ink')
})
