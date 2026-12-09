/**
 * patch-image-gen.mjs 的回归：拿本机实际安装的 dsh-image-gen 0.12.5 打包文件跑一遍。
 *
 * 补丁是构建期按锚点字符串改第三方 bundle 的，锚点漂移时构建会失败——这里提前发现。
 * 找不到 bundle 时整组跳过（CI 里没有这份文件）；用 YX_IMAGE_GEN_CLIENT 可以指到别处。
 * 只在临时目录里改副本，绝不动正在用的那份。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..', '..')
const script = join(here, 'patch-image-gen.mjs')
const bundle = process.env.YX_IMAGE_GEN_CLIENT
  || join(repoRoot, 'dsh-home', 'profiles', 'study', 'node_modules', 'dsh-image-gen', 'lib', 'client.js')
const describeBundle = existsSync(bundle) ? describe : describe.skip

function runPatch() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-image-gen-patch-'))
  const target = join(dir, 'client.js')
  copyFileSync(bundle, target)
  const run = () => execFileSync(process.execPath, [script, target], { encoding: 'utf8' })
  try {
    const first = run()
    const patched = readFileSync(target, 'utf8')
    const second = run()
    assert.equal(readFileSync(target, 'utf8'), patched, '第二次运行不应该再改动文件')
    return { first, second, patched }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describeBundle('patch-image-gen.mjs', () => {
  test('每一段补丁都打上了，产物仍是合法的 JS', () => {
    const { first, patched } = runPatch()
    for (const mark of ['dsh-ig:studio:model', 'yx-landing-keep-v1', 'yx-canvas-keepalive-v2', 'yx-canvas-column-pos-v1', 'yx-canvas-camera-guard-v1', 'yx-pill-label-v1', 'yx-material-studio-v3', 'yx-canvas-toolbar-overlap-v1', 'yx-gallery-delete-fast-v1', 'yx-hero-reference-v1']) {
      assert.ok(patched.includes(mark), `${mark} 没有打上：${first}`)
    }
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', script], { encoding: 'utf8' }))
  })

  test('项目主视觉：generate 带参考图、selectedBlob、canReference 各只出现一次', () => {
    const { patched } = runPatch()
    const count = (needle) => patched.split(needle).length - 1
    assert.equal(count('generate: (nextPrompt, nextRatio, yxOptions) => {'), 1)
    assert.equal(count('selectedBlob: () => selected === null ? null : fetchAttachmentBlob(selected.attachment),'), 1)
    assert.equal(count('canReference: activeProfile !== void 0 && studioModelOptionsForMode(activeProfile, "edit").length > 0,'), 1)
    // 参考图走插件自己的图生图提交：切到 edit 模式并挂上这一张图。
    assert.equal(count('yxPendingRef.current = { prompt: nextPrompt, edit: true };'), 1)
    assert.equal(count('referencesRef.current = [yxRefItem];'), 1)
    const referenceBranch = patched.slice(patched.indexOf('generate: (nextPrompt, nextRatio, yxOptions) => {'), patched.indexOf('yxPendingRef.current = { prompt: nextPrompt, ratio: nextRatio };'))
    assert.match(referenceBranch, /setMode\("edit"\);/)
    assert.match(referenceBranch, /setReferences\(\[yxRefItem\]\);/)
    // 不带参考图时行为和 v3 完全一样。
    assert.equal(count('yxPendingRef.current = { prompt: nextPrompt, ratio: nextRatio };'), 1)
    assert.doesNotMatch(referenceBranch, /setMode\("generate"\);/)
  })

  test('重复运行是幂等的', () => {
    const { second } = runPatch()
    assert.match(second, /already patched/)
  })
})
