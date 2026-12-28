import test from 'node:test'
import assert from 'node:assert/strict'
import {createProjectNavigation} from '../src/client/session-focus.ts'
function setup(recorded:Record<string,string[]>={},links:Record<string,string[]>={},persist=true){
  const writes:string[]=[]
  const nav=createProjectNavigation({
    createSession:async()=>'fresh',openSession(){},changed(){},
    async read(){return {links,recorded,projectId:'A'}},
    async focus(projectId,sessionId){
      writes.push(projectId)
      if(persist&&sessionId)recorded[projectId]=[sessionId]
    },
  })
  return {nav,writes}
}
test('expert binds only the active unowned session and verifies subsequent sends without rewriting',async()=>{
  const {nav,writes}=setup()
  await assert.rejects(nav.expertProject('s',()=>true))
  await nav.expertProject('s',()=>true,true)
  await nav.expertProject('s',()=>true,false,'A')
  await assert.rejects(nav.expertProject('s',()=>true,false,'B'))
  assert.deepEqual(writes,['A'])
})
test('never reassign conflicting, ambiguous or stale expert sessions',async()=>{
  for(const {nav,writes} of [setup({B:['s']}),setup({A:['s'],B:['s']}),setup({},{B:['s']})]){
    await assert.rejects(nav.expertProject('s',()=>true,true))
    assert.deepEqual(writes,[])
  }
  const {nav,writes}=setup()
  const p=nav.expertProject('s',()=>true,true)
  nav.cancel()
  await assert.rejects(p)
  await assert.rejects(nav.expertProject('s',()=>false,true))
  assert.deepEqual(writes,[])
})
test('focus response without recorded ownership is not an acknowledgement',async()=>{
  await assert.rejects(setup({},{},false).nav.expertProject('s',()=>true,true))
})
