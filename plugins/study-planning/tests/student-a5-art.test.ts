import test from 'node:test'
import assert from 'node:assert/strict'
import { a5PriceMinor, decodeA5Art } from '../src/client/student-a5-art.ts'

test('A5 price uses the correct one-image price and rejects a missing or duplicate catalog row',()=>{
  const row={model:'gpt-image-2.6-flare',creditsPerImage:1.25}
  assert.equal(a5PriceMinor({pricing:{imageModels:[row,{model:'gpt-image-2.6-sunburst',creditsPerImage:10}]}}),1_250_000)
  assert.equal(a5PriceMinor({pricing:{imageModels:[row,row]}}),undefined)
  assert.equal(a5PriceMinor({pricing:{imageModels:[{...row,creditsPerImage:0}]}}),undefined)
})
test('A5 illustration panel data is bound to both document revisions and each approved PNG digest',()=>{
  const slot={slot:'cover',page:1,state:'review',attempt:1,canGenerate:true,digest:'f'.repeat(64)}
  const view={available:true,scope:{planningRevision:6,draftRevision:3},status:[slot]}
  assert.deepEqual(decodeA5Art(view,6,3),{available:true,status:[slot]})
  assert.equal(decodeA5Art(view,6,4),null)
  assert.equal(decodeA5Art({...view,status:[{...slot,digest:'x'}]},6,3),null)
  assert.equal(decodeA5Art({...view,status:[slot,slot]},6,3),null)
})
