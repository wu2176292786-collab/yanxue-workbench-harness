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

import {dispatchApi} from '../src/client/dispatch-api.ts'
test('首次从新会话进入共创时自动关联，后续核对只读',async t=>{
  const {nav,writes}=setup()
  const previous=globalThis.fetch
  const w=globalThis as any
  const old=w.window
  t.after(()=>{globalThis.fetch=previous;w.window=old})
  w.window={__studyExpertProject:nav.expertProject}
  globalThis.fetch=async url=>{
    assert.equal(url,'/study/api/projects/A/studio/desk')
    return Response.json({dispatch:1,room:{version:0}})
  }
  const api=dispatchApi('s',()=>true)
  const [first,second]=await Promise.all([api.load(),api.load()])
  assert.equal(first.project.projectId,'A')
  assert.equal(second.project.projectId,'A')
  assert.deepEqual(writes,['A'])
})
