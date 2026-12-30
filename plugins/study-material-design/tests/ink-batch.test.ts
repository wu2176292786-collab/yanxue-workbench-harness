import {test} from 'node:test'
import assert from 'node:assert/strict'
import {deferOverflow,type Choice,type Plan} from '../src/client/desk/preparation.ts'

test('分批保留手动留后、已取消的项和规格，不改原草稿',()=>{
  const plan:Plan={edits:{'8':{sizeIndex:2,quantity:'90'},'0':{later:true}},extra:[]}
  const rows:Choice[]=Array.from({length:9},(_,i)=>({key:String(i),materialId:'poster',sizeIndex:0,
    quantity:'1',picked:i!==1,later:i===0,basis:''}))
  const result=deferOverflow(plan,rows)
  assert.deepEqual(result.edits,{'0':{later:true},'8':{later:true,sizeIndex:2,quantity:'90'}})
  assert.equal(plan.edits['8']?.later,undefined)
  assert.deepEqual(deferOverflow(plan,rows.slice(0,8)),plan)
})
