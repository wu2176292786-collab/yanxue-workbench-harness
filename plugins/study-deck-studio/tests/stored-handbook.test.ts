import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../src/index.ts'
import { registerDeckStudioTools } from '../src/tools.ts'
import { openDeck, readPartText } from '../src/deck-file.ts'

const projectId = 'p_' + 'A'.repeat(40)
const keys = { student: ['intro','packing','schedule','tasks','safety','evaluation'], teacher: ['staffing','rollcall','schedule','guidance','emergency','evaluation'] }
test('项目手册：按受众取已核对正文，锁版本、保留全部章节，不接收自拼内容', async t => {
  const root = await mkdtemp(join(tmpdir(), 'yx-stored-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools: Record<string, any> = {}
  let payload: any
  let path = ''
  registerDeckStudioTools({ tools: { register(tool: any) { tools[tool.name] = tool } } } as any, {
    deckRoot: root, fontFace: 'PingFang SC', maxSnapshotsPerSlide: 5, fileUrlPrefix: '/study-deck/files',
    studyApiBase: 'https://test.invalid',
    fetchImpl: (async (url: string, opts: RequestInit) => {
      path = url
      assert.equal(new Headers(opts.headers).get('x-yx-actor'), 'agent')
      return Response.json(payload)
    }) as any,
  })
  const render = (audience: string) => tools.study_generate_handbook_deck.execute({ projectId, audience, expectedRevision: 77, handbookVersion: 3, manual: '伪造数据' }, {})
  for (const audience of ['student','teacher'] as const) {
    payload = { projectId, audience, revision: 77, version: 3, ready: true, keys: keys[audience],
      chapters: Object.fromEntries(keys[audience].map(k => [k,{ stale: false, content: audience + ':' + k + '\n|表格一|\n正文\n|表格二|' }])),
      facts: { theme: '自然探索', contact: '不应出现' } }
    const out = await render(audience)
    assert.equal(out.ok, true, out.text)
    assert.equal(path, 'https://test.invalid/api/projects/' + projectId + '/planning/handbooks/' + audience + '/render')
    assert.equal(out.type, audience + '_handbook')
    assert.ok(out.url.startsWith('/study-deck/files/' + projectId + '-' + audience + '-v3-r77-'))
    assert.match(out.url, /-[a-f0-9-]{36}\.pptx$/)
    const deck = await openDeck(join(root, out.deckPath))
    const xml = (await Promise.all(deck.slides.map(s => readPartText(deck.zip, s.slidePath)))).join('')
    for (const k of keys[audience]) assert.ok(xml.includes(audience + ':' + k))
    assert.match(xml, /表格二/)
    assert.doesNotMatch(xml, /不应出现|伪造数据/)
    const undo = await tools.study_undo_slide.execute({ deckPath: out.deckPath, slideIndex: 1 }, {})
    assert.equal(undo.error, 'handbook_readonly')
  }
  const valid = payload
  for (const changes of [{ projectId:'p_other' }, { audience:'student' }, { version:4 }, { revision:76 }, { ready:false }, { chapters:{} },
    { chapters:{ ...valid.chapters, staffing:{ stale:true,content:'陈旧' } } }]) {
    payload = { ...valid, ...changes }
    assert.equal((await render('teacher')).ok, false)
  }
  await assert.rejects(async () => render('invalid'), /audience/)
  assert.equal((await readdir(root)).length, 2)
})
test('下载仅允许本目录普通演示文件，不跟随符号链接', async t => {
  const root = await mkdtemp(join(tmpdir(), 'yx-download-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'note.txt'), 'placeholder')
  await symlink(join(root, 'note.txt'), join(root, 'link.pptx'))
  let handler: any
  apply({ tools:{ register() {} }, skills:{ register() {} }, effect(fn: any) { fn() }, webServer:{ register(r: any) { handler = r.handler } } } as any, { deckRoot:root })
  for (const [name,code] of [['note.txt',400],['nested%2Fchild.pptx',400],['link.pptx',404]] as const) {
    let status = 0
    await handler({ method:'GET', url:'/study-deck/files/' + name },{ writeHead(n: number){ status=n }, end(){} })
    assert.equal(status, code)
  }
})
