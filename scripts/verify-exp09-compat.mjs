// 只在临时目录恢复 wuliang 原镜像的模型路由。不要在共享镜像构建中应用补丁。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const harness = 'deploy/images/harness'
const hashes = {
  'entrypoint.mjs': 'a86df476581730f2e93bdbc28645ee154040d92765dd8cce16004ce068f7cac1',
  'user-layer.mjs': 'aaa68697539df9e8e9e4cf31d2dd0746c1ee5309e8282610b27dd9b413e094fd',
}

test('EXP-09 仅在临时副本复原原镜像两份脚本，验证文字路由、个人选择与降级', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'exp09-compat-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const dir = join(cwd, harness)
  mkdirSync(dir, { recursive: true })
  for (const name of Object.keys(hashes)) copyFileSync(join(root, harness, name), join(dir, name))
  // 阻止 git 在调用者的工作树中查找仓库。
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  execFileSync('git', ['apply', '--whitespace=error', join(root, 'docs/ops/exp-09-wuliang-compat.patch')], { cwd, env })
  for (const [name, expected] of Object.entries(hashes)) {
    const path = join(dir, name)
    // Verify the historical routing bytes separately from the new catalog check.
    const config = `const PLATFORM_CONFIG_URL = (process.env.YX_PLATFORM_CONFIG_URL ?? '').trim()
const PLATFORM_CONFIG_TOKEN = (process.env.YX_PLATFORM_CONFIG_TOKEN ?? '').trim()
`
    const preflight = `// 先核验镜像与平台目录。拒绝试点时不能覆盖原卷上的模型选择和用户设置。
${config}const profileManifest = JSON.parse(readFileSync(join(IMAGE_PROFILE, 'package.json'), 'utf8'))
const { assertExpertCatalog } = await import('./plugin-controls.mjs')
const fetched = await fetchCatalog()
assertExpertCatalog(profileManifest, fetched)

`
    // 当前入口还包含生产专用校验和预下载。仅还原灰度运行路径，再与原始摘要比对。
    const original = readFileSync(path, 'utf8')
      .replace(/^const imageMode = .*\nif \(imageMode .*\nconst production = .*\n/m, '')
      .replace(/^let productionArchives\n/m, '')
      .replace(/^if \(production\) \{\n(?:  .*\n)+\}\n/gm, '')
      .replace(/^ *(?:if \(production(?: && .*?)?\) (?!\{)|\.\.\.\(production && ).*\n/gm, '')
      .replace(/^      let buffer\n      if \(production\) \{\n        buffer = .*\n      \} else \{\n((?:        .*\n)+)      \}\n/m,
        (_, ordinary) => ordinary.replace(/^  /gm, '').replace('buffer = Buffer.from', 'const buffer = Buffer.from'))
      .replace(preflight, '')
      .replace('const PLATFORM_DIR =', config + 'const PLATFORM_DIR =')
      .replace('for (const [name, spec] of Object.entries(profileManifest',
        "const profileManifest = JSON.parse(readFileSync(join(PROFILE_LINK, 'package.json'), 'utf8'))\nfor (const [name, spec] of Object.entries(profileManifest")
      .replace('async function applyPlatformConfig() {', '$&\n  const fetched = await fetchCatalog()')
      .replace(
      `if (process.env.YX_EXPERT_PROFILE === 'study-experts') {
  const { installPilotToken } = await import('./plugin-controls.mjs')
  await installPilotToken(process.env, mkdirSync, writeReadOnlyFile)
} else `, '')
    assert.equal(createHash('sha256').update(original).digest('hex'), expected, name)
    execFileSync(process.execPath, ['--check', path])
  }
  const { routeProfile, normalizeRoutedBase, composeProfilePatch, extractUserLayer } =
    await import(pathToFileURL(join(dir, 'user-layer.mjs')).href)
  const base = readFileSync(join(root, 'deploy/profiles/study-lite/cordis.patch.yml'), 'utf8')
  const catalog = { models: ['yx-agent', 'manual-test', 'MiniMax-M3.1-Flash'].map(id => ({ id, kind: 'text' })) }
  assert.equal(routeProfile(base, '', null), base)
  assert.equal(routeProfile(base, '', { models: [{ id: 'yx-agent', kind: 'image' }] }), base)
  const routed = routeProfile(base, '', catalog)
  assert.match(routed, /^    model: "yx-agent"$/m)
  assert.equal(normalizeRoutedBase(routed, base), base)
  const pref = '- id: locale\n  config:\n    preference: zh'
  const saved = composeProfilePatch(routed.replace('"yx-agent"', '"manual-test"'), pref)
  assert.match(routeProfile(base, saved, catalog), /^    model: "manual-test"$/m)
  assert.equal(extractUserLayer(normalizeRoutedBase(saved, base), base).userLayer, pref)
  assert.equal(routeProfile(base, saved, { models: catalog.models.slice(0, 1) }), routed)
})
