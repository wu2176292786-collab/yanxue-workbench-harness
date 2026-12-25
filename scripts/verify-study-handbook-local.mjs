// Integration smoke test. Synthetic content, loopback backend, no AI/provider.
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

test('双版入库、真实 Word/PDF/PPTX、审核由人完成，并在改稿后作废旧成果', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'yx-book-loopback-'))
  process.env.TENANT_AUTH_MODE = 'required'
  process.env.TENANT_TOKEN_SECRET = 'offline-handbook-fixture-hmac-1234567890'
  process.env.YX_DATA_DIR = temp
  // 无浏览器证明的本机测试：按「用户（策划工作台）」执行 PATCH / ahead 等操作
  process.env.NODE_ENV = 'test'
  process.env.YX_LOCAL_TRUST_BROWSER = '1'
  // 明确走离线本地渲染路径（计划 §5.5）：无渲染服务地址 + 显式 DSH_OFFICE_PYTHON
  delete process.env.YX_HANDBOOK_RENDER_BASE
  const pair = generateKeyPairSync('ed25519')
  process.env.YX_HANDBOOK_PRIVATE_KEY_FILE = join(temp,'private.pem')
  process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE = join(temp,'public.json')
  process.env.YX_HANDBOOK_STORE_DIR = join(temp,'books')
  writeFileSync(process.env.YX_HANDBOOK_PRIVATE_KEY_FILE,pair.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600})
  writeFileSync(process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE,JSON.stringify({t_aaaaaaaaaaaaaaaa:{fixture:pair.publicKey.export({format:'pem',type:'spki'})}}))
  const encode = x => Buffer.from(JSON.stringify(x)).toString('base64url')
  const now = Math.floor(Date.now()/1000)
  const unsigned = encode({ alg:'HS256', typ:'JWT' }) + '.' + encode({
    iss:'yanxue-spawner',aud:'yanxue-study-backend',sub:'t_aaaaaaaaaaaaaaaa',inst:'fixture',nbf:now,exp:now+3600,scope:'study:read study:write',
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
  // 用户允许助手连续做到手册阶段（阶段闸门只有用户能开；见 planning/routes.ts /ahead）
  const ahead = await request('POST','/ahead',{ expectedRevision:0,through:'handbook' })
  assert.equal(ahead.statusCode,200,ahead.body)
  const teacher = Object.fromEntries(keys.teacher.map(k => [k, '教师专用演练：分工和应急安排。']))
  const student = Object.fromEntries(keys.student.map(k => [k, '学生观察任务：记录一株幼苗。']))
  const writeStudent = await request('PATCH',paths.student,{ expectedRevision:ahead.json().revision,chapters:student })
  assert.equal(writeStudent.statusCode,200,writeStudent.body)
  const writeTeacher = await request('PATCH',paths.teacher,{ expectedRevision:writeStudent.json().revision,chapters:teacher })
  assert.equal(writeTeacher.statusCode,200,writeTeacher.body)
  const state = await request('GET',paths.student)
  assert.ok(!state.body.includes('教师专用演练'))
  const { revision,version } = state.json()
  const deckRoot = join(temp,'decks')
  const { apply:office } = await import('../plugins/study-manual/src/index.ts')
  const { apply:proxy } = await import('../plugins/study-material-design/src/index.ts')
  const tools = new Map()
  office({tools:{register(tool){tools.set(tool.name,tool)}},effect(){}},{outputDir:join(temp,'manual'),studyApiBase:base,fontFamily:'PingFang SC'})
  let handler
  proxy({ on(){},tools:{register(){}},skills:{register(){}},systemPrompt:{context(){}},inject(){},effect(f){f()},
    webServer:{register(route){handler=route.handler}} },{studyApiBase:base,stateFile:join(temp,'proxy.json')})
  const server = createServer(handler)
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const origin = 'http://127.0.0.1:'+server.address().port
  let file
  const other = (await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'另一项目'}})).json().project.projectId
  for (const audience of ['student','teacher']) {
    const input = {projectId,audience,expectedRevision:revision,handbookVersion:version}
    for (const format of ['docx','pdf','pptx']) {
      const result = format === 'pptx' ? await generateStoredHandbook(input,
        { deckRoot,studyApiBase:base,fontFace:'Arial',maxSnapshotsPerSlide:5,fileUrlPrefix:'/study-deck/files' })
        : await tools.get('study_make_handbook_document').execute({...input,format},{})
      if (format === 'pptx' && audience === 'student') file = result
      const response = await fetch(origin+result.url)
      assert.equal(response.status,200)
      assert.ok(response.headers.get('content-disposition').includes('attachment'))
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.equal((await fetch(origin+result.url.replace(projectId,other))).status,404)
      assert.equal((await fetch(origin+result.url.replace('/'+audience+'/',audience==='student'?'/teacher/':'/student/'))).status,404)
      assert.equal((await fetch(base+result.url.slice(6))).status,401)
      const local = join(temp,audience+'.'+format)
      writeFileSync(local,bytes)
      const inspect = `
import sys,zipfile
f=sys.argv[1]
if f.endswith('.pdf'):
 from pypdf import PdfReader
 print(''.join(page.extract_text() for page in PdfReader(f).pages))
else:
 with zipfile.ZipFile(f) as z:
  assert z.testzip() is None
  print(''.join(z.read(n).decode() for n in z.namelist() if n.startswith(('word/document.xml','ppt/slides/slide'))))
`
      const text = execFileSync(process.env.DSH_OFFICE_PYTHON || 'python3',['-I','-c',inspect,local],{encoding:'utf8'}).replace(/\s/g,'')
      assert.ok(text.includes(audience==='student'?'学生观察任务':'教师专用演练'),format+' 正文')
      assert.ok(!text.includes(audience==='teacher'?'学生观察任务':'教师专用演练'))
      t.diagnostic(audience+' '+format+' verified: '+bytes.length+' bytes')
    }
  }
  const registration = await request('POST','/artifacts',{expectedRevision:revision,inputRevision:file.inputRevision,handbookVersion:file.handbookVersion,
    type:file.type,title:file.title,url:file.url},'agent')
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
  assert.equal((await fetch(origin+file.url)).status,200)
  assert.equal(final.artifacts.find(a=>a.artifactId===got.artifact.artifactId).stale,true)
})
