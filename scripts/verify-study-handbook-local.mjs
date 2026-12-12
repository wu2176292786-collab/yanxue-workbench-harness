// Integration smoke test. Synthetic content, loopback backend, no AI/provider.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

test('双版入库、真实 PPTX、审核由人完成，并在改稿后作废旧成果', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'yx-book-loopback-'))
  process.env.TENANT_AUTH_MODE = 'required'
  process.env.TENANT_TOKEN_SECRET = 'offline-handbook-fixture-hmac-1234567890'
  process.env.YX_DATA_DIR = temp
  const encode = x => Buffer.from(JSON.stringify(x)).toString('base64url')
  const now = Math.floor(Date.now()/1000)
  const unsigned = encode({ alg:'HS256', typ:'JWT' }) + '.' + encode({
    iss:'yanxue-spawner',aud:'yanxue-study-backend',sub:'t_aaaaaaaaaaaaaaaa',nbf:now,exp:now+3600,scope:'study:read study:write',
  })
  process.env.YX_TENANT_TOKEN = unsigned + '.' + createHmac('sha256', process.env.TENANT_TOKEN_SECRET).update(unsigned).digest('base64url')
  t.after(() => rmSync(temp, { recursive:true, force:true }))
  const { buildApp } = await import('../study-mock/server/src/app.ts')
  const { JsonlProjectStore } = await import('../study-mock/server/src/projects/store.ts')
  const { JsonlPlanningStore } = await import('../study-mock/server/src/planning/store.ts')
  const { MemoryAuthStore } = await import('../study-mock/server/src/auth/store.ts')
  const { LocalStorageDriver } = await import('../study-mock/server/src/storage/index.ts')
  const { LogSmsSender } = await import('../study-mock/server/src/auth/sms.ts')
  const { generateStoredHandbook } = await import('../plugins/study-deck-studio/src/stored-handbook.ts')
  const app = buildApp({ projectStore:new JsonlProjectStore(join(temp,'projects.jsonl')),
    planningStore:new JsonlPlanningStore(join(temp,'planning.jsonl')), storage:new LocalStorageDriver(),
    authStore:new MemoryAuthStore(), smsSender:new LogSmsSender(), drivers:{ storage:'local', authStore:'memory' } })
  t.after(() => app.close())
  const base = await app.listen({ host:'127.0.0.1', port:0 })
  const headers = { authorization:'Bearer ' + process.env.YX_TENANT_TOKEN }
  const created = await app.inject({ method:'POST', url:'/api/projects', headers, payload:{ name:'自然探索·测试',theme:'自然探索' } })
  assert.equal(created.statusCode,201,created.body)
  const projectId = created.json().project.projectId
  const request = (method, tail, payload, actor) => app.inject({method,url:'/api/projects/'+projectId+'/planning'+tail,
    headers: actor ? { ...headers,'x-yx-actor':actor } : headers, payload })
  const paths = { student:'/handbooks/student', teacher:'/handbooks/teacher' }
  const keys = {}
  for (const audience of ['student','teacher']) {
    const read = await request('GET',paths[audience])
    assert.equal(read.statusCode,200,read.body)
    keys[audience] = read.json().keys
  }
  const teacher = Object.fromEntries(keys.teacher.map(k => [k, '教师专用演练：分工和应急安排。']))
  const student = Object.fromEntries(keys.student.map(k => [k, '学生观察任务：记录一株幼苗。']))
  const writeStudent = await request('PATCH',paths.student,{ expectedRevision:0,chapters:student })
  assert.equal(writeStudent.statusCode,200,writeStudent.body)
  const writeTeacher = await request('PATCH',paths.teacher,{ expectedRevision:writeStudent.json().revision,chapters:teacher })
  assert.equal(writeTeacher.statusCode,200,writeTeacher.body)
  const state = await request('GET',paths.student)
  assert.ok(!state.body.includes('教师专用演练'))
  const { revision,version } = state.json()
  const deckRoot = join(temp,'decks')
  const file = await generateStoredHandbook({ projectId,audience:'student',expectedRevision:revision,handbookVersion:version },
    { deckRoot,studyApiBase:base,fontFace:'Arial',maxSnapshotsPerSlide:5,fileUrlPrefix:'/study-deck/files' })
  assert.equal(readFileSync(join(deckRoot,file.deckPath)).subarray(0,2).toString(),'PK')
  assert.ok(file.slideCount > 0)
  const registration = await request('POST','/artifacts',{expectedRevision:revision,inputRevision:file.inputRevision,handbookVersion:file.handbookVersion,
    type:file.type,title:file.title,url:'/study-deck/files/'+encodeURIComponent(file.deckPath)},'agent')
  assert.equal(registration.statusCode,200,registration.body)
  const got = registration.json()
  assert.equal(got.artifact.reviewStatus,'draft')
  const tail = '/artifacts/'+got.artifact.artifactId
  assert.equal((await request('PATCH',tail,{expectedRevision:got.revision,reviewStatus:'approved'},'agent')).statusCode,403)
  const approved = await request('PATCH',tail,{expectedRevision:got.revision,reviewStatus:'approved'})
  assert.equal(approved.statusCode,200,approved.body)
  const edited = await request('PATCH',paths.student,{expectedRevision:approved.json().revision,chapters:{[keys.student[0]]:'改为记录两株幼苗。'}})
  assert.equal(edited.statusCode,200,edited.body)
  const final = (await request('GET','')).json()
  assert.equal(final.artifacts.find(a=>a.artifactId===got.artifact.artifactId).stale,true)
})
