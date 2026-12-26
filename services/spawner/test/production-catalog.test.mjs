import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../src/http/app.ts'
import { loadConfig, ConfigError } from '../src/config.ts'
import { proofPath } from '../src/proxy/browser-proof.ts'

const key = () => randomBytes(32).toString('hex')
const image = 'sha256:' + key(), token = key(), common = key()
const base = {
  YX_DATABASE_URL: 'postgres://localhost/test', YX_PUBLIC_BASE_URL: 'http://127.0.0.1:1',
  YX_SESSION_SECRET: key(), YX_TENANT_TOKEN_SECRET: key(), YX_BROWSER_PROOF_KEY: key(),
  YX_INSTANCE_WEB_PROXY_TOKEN: key(), YX_PLATFORM_CONFIG_TOKEN: common, YX_INSTANCE_IMAGE: image,
  YX_INSTANCE_PRODUCTION_IMAGE_ID: image, YX_INSTANCE_PRODUCTION_CATALOG_TOKEN: token,
  YX_INSTANCE_PRODUCTION_PLUGINS: '[]',
}

test('production requires an explicit image, reviewed catalog and separate keys', () => {
  assert.equal(loadConfig(base).instances.production.imageId, image)
  for (const patch of [
    {YX_INSTANCE_WEB_PROXY_TOKEN:common}, {YX_INSTANCE_WEB_PROXY_TOKEN:""},
    {YX_INSTANCE_IMAGE:'unrelated'}, {YX_INSTANCE_PRODUCTION_IMAGE_ID:''},
    {YX_INSTANCE_PRODUCTION_CATALOG_TOKEN:common}, {YX_BROWSER_PROOF_KEY:token},
    {YX_BROWSER_PROOF_KEY:base.YX_TENANT_TOKEN_SECRET}, {YX_INSTANCE_PRODUCTION_PLUGINS:''},
    {YX_INSTANCE_PRODUCTION_PLUGINS:'null'}, {YX_INSTANCE_PRODUCTION_PLUGINS:'[{}]'},
    {YX_INSTANCE_STUDY_API_BASE:'http://study-pilot:8896'},
    {YX_INSTANCE_PRODUCTION_PLUGINS: JSON.stringify([{name:'dsh-study-experts',version:'1.0.0',sha256:key()}])},
  ]) assert.throws(() => loadConfig({...base,...patch}), ConfigError)
  for (const path of ['/api/studio/desk','/api/studio/desk/projects','/api/projects/p_1/studio/desk'])
    assert.equal(proofPath('/study'+path), path)
  assert.equal(proofPath('/study/api/studio/desk/admin'), null)
})

test('production role pin must match a distinct reviewed canary and the original production default', () => {
  const canary = 'sha256:' + key()
  const env = {...base, YX_INSTANCE_CANARY_USER_ID:'u_roleTarget01', YX_INSTANCE_CANARY_IMAGE_ID:canary,
    YX_INSTANCE_PRODUCTION_CANARY_IMAGE_ID:canary}
  assert.equal(loadConfig(env).instances.production.canaryImageId, canary)
  for (const patch of [
    {YX_INSTANCE_CANARY_USER_ID:''}, {YX_INSTANCE_CANARY_IMAGE_ID:''},
    {YX_INSTANCE_PRODUCTION_CANARY_IMAGE_ID:'sha256:' + key()},
    {YX_INSTANCE_PRODUCTION_IMAGE_ID:canary}, {YX_INSTANCE_IMAGE:canary},
    {YX_INSTANCE_CANARY_IMAGE_ID:image, YX_INSTANCE_PRODUCTION_CANARY_IMAGE_ID:image},
    {YX_INSTANCE_PRODUCTION_IMAGE_ID:'',YX_INSTANCE_PRODUCTION_CATALOG_TOKEN:'',YX_INSTANCE_PRODUCTION_PLUGINS:''},
  ]) assert.throws(() => loadConfig({...env,...patch}), ConfigError)
})

test('production drops only verified legacy overrides, scopes downloads and fails on drift', async t => {
  const dir=mkdtempSync(join(tmpdir(),'exp10-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const pins=['material-design','planning','photo-deck'].map((n,i)=>({
    name:'dsh-study-'+n, version:['0.4.10','0.1.2','0.3.6'][i],
    sha256:createHash('sha256').update(n).digest('hex'),
  }))
  const reader=key()
  const config=loadConfig({...base,YX_INSTANCE_CATALOG_TOKEN:reader,YX_INSTANCE_PRODUCTION_PLUGINS:JSON.stringify(pins)})
  const ids=pins.map((p,i)=>'pp_'+String(i).padStart(16,'0'))
  const paths=ids.map(id=>'/internal/plugins/'+id+'.tgz')
  const plugins=pins.map(({name,version},i)=>({name,version,url:config.platform.internalBaseUrl+paths[i]}))
  const rows=plugins.map((p,i)=>({package_name:p.name,version:p.version,enabled:true,
    id:ids[i],tarball_file:ids[i]+'.tgz',replaces_builtin:p.name}))
  for (const row of rows) writeFileSync(join(dir,row.tarball_file),row.package_name.slice('dsh-study-'.length))
  const source={revision:1,plugins,builtinPlugins:[],disabledPlugins:[],models:[{id:'text',kind:'text'}]}
  const copy=structuredClone(source)
  const app=createApp({config,pool:{},logger(){},platform:{
    readCatalog:()=>source,findPlugin:async id=>rows.find(p=>p.id===id),pluginTarballPath:file=>join(dir,file),
  }})
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve))
  t.after(()=>app.close())
  const get=(path='/internal/instance-config',k=token,method='GET')=>fetch('http://127.0.0.1:'+app.server.address().port+path,{method,headers:{authorization:'Bearer '+k}})
  assert.equal((await get(undefined,token,'POST')).status,404)
  assert.equal((await get(undefined,key())).status,404)
  const production=await (await get()).json()
  assert.equal(production.studyProfile,'study-production')
  assert.deepEqual(production.plugins,[{...plugins[2],sha256:pins[2].sha256}])
  assert.deepEqual(await (await get(undefined,common)).json(),copy)
  assert.equal((await get(paths[0])).status,404)
  assert.equal(await (await get(paths[2])).text(),'photo-deck')
  assert.equal(await (await get(paths[0],common)).text(),'material-design')
  const catalog=await (await get(undefined,reader)).json()
  assert.deepEqual(catalog,copy)
  const path=new URL(catalog.plugins[0].url).pathname
  const download=await get(path,reader)
  assert.equal(download.status,200)
  assert.equal(await download.text(),'material-design')
  for (const credential of [reader,token])
    assert.equal((await get(paths[2],credential,'POST')).status,404)
  // Unpublishing must revoke the reader's access even while the file and row remain.
  source.plugins=plugins.slice(1)
  assert.equal((await get(path,reader)).status,404)
  assert.equal(await (await get(path,common)).text(),'material-design')
  source.plugins=plugins
  source.disabledPlugins.push('dsh-study-planning')
  assert.equal((await get()).status,503)
  source.disabledPlugins.pop()
  rows[2].replaces_builtin='dsh-study-planning'
  assert.equal((await get()).status,503)
  rows[2].replaces_builtin=plugins[2].name
  writeFileSync(join(dir,rows[2].tarball_file),'changed')
  assert.equal((await get(paths[2])).status,503)
  assert.equal((await get()).status,503)
  assert.deepEqual(source,copy)
})
