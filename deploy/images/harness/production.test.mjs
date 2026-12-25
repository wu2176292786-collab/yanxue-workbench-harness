import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assertExpertCatalog } from './plugin-controls.mjs'
import { checkProductionTenant, downloadProductionPlugins, productionBase } from './production.mjs'

const profile = JSON.parse(readFileSync(new URL('../../profiles/study-experts/package.json', import.meta.url)))
const env = {
  YX_EXPERT_PROFILE: 'study-production', YX_STUDY_PRODUCTION: '1',
  YX_PLATFORM_CONFIG_URL: 'http://spawner:8080/internal/instance-config', YX_PLATFORM_CONFIG_TOKEN: 'config',
  YX_STUDY_API_BASE: 'http://study-backend:8896', YX_INSTANCE_ID: 'inst_0123456789abcdef', YX_TENANT_ID: 't_0123456789abcdef',
}
const archive = Buffer.from('pinned')
const overlay = { name: 'dsh-study-trip-workflow', version: '1.0.0', url: 'http://spawner:8080/internal/plugins/pp_0123456789abcdef.tgz',
  sha256: createHash('sha256').update(archive).digest('hex') }
const catalog = { studyProfile: 'study-production', plugins: [overlay], disabledPlugins: [], models: [{kind:'text',id:'yx-agent'}] }

test('生产目录只接受经过摘要固定的同源插件，拒绝停用、替换、跨源与非生产目录', () => {
  assertExpertCatalog(profile, catalog, env)
  for (const overrides of [{ studyProfile: undefined }, {models:[]}, {models:[{kind:'image', id:'yx-agent'}]},
    {disabledPlugins:['dsh-study-experts']}, {plugins:[overlay,overlay]}, {plugins:null}])
    assert.throws(() => assertExpertCatalog(profile, {...catalog,...overrides}, env))
  for (const change of [{name:'dsh-study-planning'}, {name:'dsh-unsupported'}, {sha256:undefined}, {version:''},
    {replacesBuiltin:'dsh-study-material-design'}, {url:overlay.url.replace('spawner','other')}, {url:overlay.url+'?changed'},
    {url:overlay.url.replace('/plugins/', '/admin/../plugins/')}, {url:overlay.url.replace('pp_', 'other_')}])
    assert.throws(() => assertExpertCatalog(profile, {...catalog,plugins:[{...overlay,...change}]}, env))
  for (const change of [{YX_STUDY_PRODUCTION:undefined}, {YX_EXPERT_PROFILE:'study-experts'},
    {YX_PLATFORM_CONFIG_TOKEN:''}, {YX_EXPERT_PILOT_TOKEN:'forbidden'}, {YX_EXPERT_PILOT_BINDINGS:'[]'},
    {YX_TENANT_TOKEN_FILE:'/tmp/other'}, {YX_STUDY_API_BASE:'http://STUDY-PILOT:8896/'}])
    assert.throws(() => assertExpertCatalog(profile, catalog, {...env,...change}))
})

test('下载插件时使用目录令牌，拒绝重定向、摘要错误或下载失败', async t => {
  let response
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, 'Bearer config')
    assert.equal(url, overlay.url)
    return response
  })
  for (response of [Response.redirect('https://outside.invalid'),new Response(null,{status:404}),new Response('modified')])
    await assert.rejects(downloadProductionPlugins(catalog,'config'),/生产插件/)
  response = new Response(archive)
  assert.deepEqual((await downloadProductionPlugins(catalog,'config')).get(overlay.name),archive)
})

function issue(patch = {}) {
  const c = {sub:env.YX_TENANT_ID, inst:env.YX_INSTANCE_ID, exp:Math.floor(Date.now()/1000)+600, ...patch}
  return 'test.' + Buffer.from(JSON.stringify(c)).toString('base64url') + '.test'
}

test('生产只验证同实例有效首签或更新的同归属续签，不接受其他租户的卷或预热凭据', async t => {
  const cold = {...env,YX_TENANT_TOKEN:issue()}
  const warm = {...env,YX_TENANT_ID:'__prewarm__'}
  let expected = cold.YX_TENANT_TOKEN
  let status = 200
  const request = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(String(url),'http://study-backend:8896/api/studio/background/pending')
    assert.equal(opts.headers.authorization,'Bearer '+expected)
    assert.equal(opts.headers['x-yx-actor'],'agent')
    assert.equal(opts.redirect,'error')
    return Response.json({active:true,jobs:[{}]}, {status})
  })
  await checkProductionTenant(warm, null)
  await assert.rejects(checkProductionTenant(warm, issue()),/预热/)
  await assert.rejects(checkProductionTenant({...warm,YX_TENANT_TOKEN:issue()},null),/预热/)
  for (const bad of [issue({sub:'another'}),issue({inst:'another'}),issue({exp:1e30}),'invalid']) {
    await assert.rejects(checkProductionTenant(cold,bad),/归属/)
    await assert.rejects(checkProductionTenant({...env,YX_TENANT_TOKEN:bad},null),/归属/)
  }
  await assert.rejects(checkProductionTenant({...env,YX_TENANT_TOKEN:issue({exp:1})},null),/过期/)
  assert.equal(request.mock.callCount(),0)
  await checkProductionTenant(cold,null)
  await checkProductionTenant(cold,issue({exp:1}))
  expected = issue({exp:Math.floor(Date.now()/1000)+900})
  await checkProductionTenant(cold,expected)
  status = 401
  await assert.rejects(checkProductionTenant(cold,expected),/鉴权/)
  assert.equal(request.mock.callCount(),4)
})

test('新卷使用生产文字路由，保留目录中可用的手选模型，不继承原卷路由脚本', () => {
  const base = readFileSync(new URL('../../profiles/study-lite/cordis.patch.yml', import.meta.url),'utf8')
  const saved = '# yx: text route enabled\n' + base.replace('MiniMax-M3.1-Flash','manual')
  assert.match(productionBase(base, '', catalog),/model: "yx-agent"/)
  const routed = productionBase(base, saved, {...catalog,models:[...catalog.models,{kind:'text',id:'manual'}]})
  assert.match(routed,/model: "manual"/)
  assert.doesNotMatch(routed,/yx: text route/)
  assert.match(productionBase(base,saved,catalog),/model: "yx-agent"/)
})

test('生产入口解包后发现版本错误，保留手选模型与用户层并拒绝启动', async t => {
  const { execFile, execFileSync } = await import('node:child_process')
  const { once } = await import('node:events')
  const { createServer } = await import('node:http')
  const { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { promisify } = await import('node:util')
  const dir = mkdtempSync(join(tmpdir(), 'exp10-workspace-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of ['user-layer.mjs', 'plugin-controls.mjs', 'production.mjs', 'image-capabilities.mjs'])
    copyFileSync(new URL(file, import.meta.url), join(dir, file))
  const source = readFileSync(new URL('entrypoint.mjs', import.meta.url), 'utf8')
    .replaceAll("'/data", "'./data")
    .replace("'/opt/harness/deploy/profiles/study-lite'", "'./image'")
  writeFileSync(join(dir, 'entrypoint.mjs'), source)
  writeFileSync(join(dir, 'study-profile'), 'study-production')
  const personal = join(dir, 'data/dsh-home/profiles/study-lite')
  mkdirSync(personal, { recursive: true })
  const saved = '    model: "manually-selected"\n# original preference\n'
  writeFileSync(join(personal, 'cordis.patch.yml'), saved)
  mkdirSync(join(dir, 'image/node_modules'), {recursive:true})
  copyFileSync(new URL('../../profiles/study-lite/cordis.patch.yml',import.meta.url), join(dir,'image/cordis.patch.yml'))
  const deps = Object.fromEntries(Object.keys(profile.dependencies).map(name => [name, '1.0.0']))
  writeFileSync(join(dir,'image/package.json'), JSON.stringify({...profile, dependencies:deps}))
  writeFileSync(join(dir,'package.json'), JSON.stringify({name:overlay.name, version:'2.0.0'}))
  const tar = execFileSync('tar', ['-czf','-','package.json'], { cwd:dir })
  const requests = []
  const server = createServer((req,res) => {
    requests.push(req.url)
    if (req.url === '/internal/instance-config') return res.end(JSON.stringify({...catalog, plugins:[{...overlay,
      url: origin + new URL(overlay.url).pathname, sha256:createHash('sha256').update(tar).digest('hex') }]}))
    if (req.url === '/api/studio/background/pending') return res.end(JSON.stringify({active:false,jobs:[]}))
    res.end(tar)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  await assert.rejects(promisify(execFile)(process.execPath,['entrypoint.mjs'], {
    cwd:dir, encoding:'utf8', timeout:10000,
    env:{...env, PATH:process.env.PATH, YX_GATEWAY_BASE_URL:origin, YX_IMAGE_GATEWAY_BASE_URL:origin,
      YX_GATEWAY_VIRTUAL_KEY:'mock', YX_STUDY_API_BASE:origin, YX_TENANT_TOKEN:issue(),
      YX_PLATFORM_CONFIG_URL:origin+'/internal/instance-config'},
  }), error => {
    assert.match(error.stderr,/生产插件安装失败/)
    return true
  })
  assert.deepEqual(requests,['/internal/instance-config','/api/studio/background/pending',new URL(overlay.url).pathname])
  assert.equal(readFileSync(join(personal,'cordis.patch.yml'),'utf8'),saved)
})
