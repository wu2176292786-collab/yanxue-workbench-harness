import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pilot} from './desk-pilot-fixture.mjs'
import {buildStudioPrompt as old} from '../src/studio/service.ts'
import {buildStudioPrompt as next} from '../src/studio/pilot-service.ts'
import {loadImageCapabilities} from '../src/templates/image-capabilities.ts'
test('pilot receives scoped prompts, other accounts and rollback stay byte-identical', async t=>{
  const {app,A,B,C,open}=await pilot(t)
  const off=open('')
  const capabilities=loadImageCapabilities()
  for(const materialId of ['badge','handbook','banner']){
    const payload={materialId,values:materialId==='badge'?{title:'海河研学',role:'学生'}:{title:'海河研学'},sizeIndex:0}
    const call=async(server,headers)=>{
      const res=await server.inject({method:'POST',url:'/api/studio/prompt',headers,payload})
      assert.equal(res.statusCode,200,res.body.slice(0,150))
      return res.json().prompt
    }
    const prior=old(payload,{capabilities}).prompt,scoped=next(payload,{capabilities}).prompt
    assert.notEqual(prior,scoped)
    assert.deepEqual(await Promise.all([call(app,B),call(app,A),call(app,C),call(off,A)]),
      [prior,scoped,prior,prior])
  }
})
