import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCatalog } from '../src/host/catalog.ts'

const official = new URL('../packs/', import.meta.url)
test('七个官方岗位从包中加载，工作台仅收到展示资料', () => {
  const { cards, issues } = createCatalog().refresh()
  assert.deepEqual(issues, [])
  assert.equal(cards[0].id, 'planning-designer')
  assert.deepEqual(cards.map(card => card.id).sort(), [
    'cost-estimator', 'course-designer', 'handbook-designer', 'material-designer',
    'planning-designer', 'resource-coordinator', 'safety-reviewer',
  ])
  for (const card of cards) {
    assert.equal(new Set(card.quickPrompts).size, 3)
    assert.match(card.avatar, /^data:image\/webp;base64,/)
    assert.deepEqual(Object.keys(card).sort(), ['avatar','category','description','id','name','profession','quickPrompts','tags','version'])
  }
})

test('单个包的清单、入口、头像或链接异常不影响其他岗位，修复后恢复', t => {
  const dir = mkdtempSync(join(tmpdir(), 'expert-check-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  cpSync(official, dir, {recursive:true})
  const pack = join(dir, 'course-designer')
  const manifest = join(pack, '.study-plugin/plugin.json')
  const json = JSON.parse(readFileSync(manifest, 'utf8'))
  const catalog = createCatalog(dir)
  assert.equal(catalog.refresh().cards.length, 7)
  function isolated() {
    const {cards, issues} = catalog.refresh()
    assert.equal(cards.length, 6)
    assert.ok(!cards.some(card => card.id === json.id))
    assert.equal(issues.length, 1)
    assert.match(issues[0], /course-designer/)
    assert.doesNotMatch(issues[0], /private-test/)
  }
  for (const change of [{entry:'../../private-test'}, {id:'planning-designer'}, {version:'bad'}, {quickPrompts:['X','X','X']}]) {
    writeFileSync(manifest, JSON.stringify({...json, ...change}))
    isolated()
  }
  writeFileSync(manifest, 'private-test')
  isolated()
  writeFileSync(manifest, JSON.stringify(json))
  for (const name of ['agents/course-designer.md','avatars/expert.webp']) {
    const path = join(pack, name)
    renameSync(path, path+'.orig')
    writeFileSync(path, 'private-test')
    isolated()
    rmSync(path)
    symlinkSync(path+'.orig', path)
    isolated()
    rmSync(path)
    renameSync(path+'.orig', path)
  }
  assert.equal(catalog.refresh().cards.length, 7)
  writeFileSync(manifest, JSON.stringify({...json, displayName:'同版本篡改'}))
  isolated()
  writeFileSync(manifest, JSON.stringify({...json, version:'1.1.0'}))
  assert.equal(catalog.refresh().cards.length, 7)
})

test('运维检查返回可用列表和隔离原因，目录恢复后消除重复告警', t => {
  const dir = mkdtempSync(join(tmpdir(), 'expert-admin-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  cpSync(official, dir, {recursive:true})
  const file = join(dir, 'course-designer/.study-plugin/plugin.json')
  const original = readFileSync(file)
  writeFileSync(file, '{"private-test":')
  const catalog = createCatalog(dir)
  const alerts: string[] = []
  const warn = (message:string) => alerts.push(message)
  catalog.refresh(warn)
  catalog.refresh(warn)
  assert.equal(alerts.length, 1)
  const command = spawnSync(process.execPath, ['inspect.mjs', dir], {cwd:new URL('../', import.meta.url), encoding:'utf8'})
  assert.equal(command.status, 1)
  assert.match(command.stdout, /研学方案策划师/)
  assert.match(command.stderr, /course-designer 清单 JSON 无效/)
  assert.doesNotMatch(command.stderr, /private-test/)
  writeFileSync(file, original)
  assert.equal(catalog.refresh(warn).cards.length, 7)
  assert.deepEqual(alerts, ['course-designer 清单 JSON 无效', '专家目录已恢复'])
})

test('计调查路线需先读策划并按写入管控，物料专家不接收任意文件路径', () => {
  const catalog = createCatalog()
  const { cards } = catalog.refresh()
  const toolsFor = (id: string) => catalog.active(id, cards.find(card => card.id === id)!.version).manifest.tools
  const resource = toolsFor('resource-coordinator')
  assert.ok(resource.read.includes('study_planning_get'))
  assert.ok(!resource.read.includes('study_planning_query_route'))
  assert.deepEqual(resource.write, ['study_planning_query_route'])
  const material = toolsFor('material-designer')
  assert.deepEqual(material.write, [])
  assert.deepEqual(material.generate, ['study_generate_approved_image'])
})
