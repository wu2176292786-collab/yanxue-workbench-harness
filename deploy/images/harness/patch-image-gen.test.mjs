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
    for (const mark of ['dsh-ig:studio:model', 'yx-landing-keep-v1', 'yx-canvas-keepalive-v2', 'yx-canvas-column-pos-v1', 'yx-canvas-camera-guard-v1', 'yx-pill-label-v1', 'yx-material-studio-v3', 'yx-canvas-toolbar-overlap-v1', 'yx-gallery-delete-fast-v1', 'yx-hero-reference-v1', 'yx-material-scoped-submit-v1']) {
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
    assert.equal(count('referenceModel: activeProfile?.editModel ? studioModelForMode(activeProfile, "edit") : model,'), 1)
    // 参考图走插件自己的图生图提交：切到 edit 模式并挂上这一张图。
    assert.equal(count('yxPendingRef.current = { prompt: nextPrompt, edit: true, ratio: nextRatio,'), 1)
    assert.equal(count('referencesRef.current = [yxRefItem];'), 1)
    const referenceBranch = patched.slice(patched.indexOf('generate: (nextPrompt, nextRatio, yxOptions) => {'), patched.indexOf('yxPendingRef.current = { prompt: nextPrompt, ratio: nextRatio,'))
    assert.match(referenceBranch, /setMode\("edit"\);/)
    assert.match(referenceBranch, /setReferences\(\[yxRefItem\]\);/)
    // 不带参考图时行为和 v3 完全一样。
    assert.equal(count('yxPendingRef.current = { prompt: nextPrompt, ratio: nextRatio,'), 1)
    assert.doesNotMatch(referenceBranch, /setMode\("generate"\);/)
  })


  test('真实宿主提交逻辑：物料强制一张，保存历史并标注项目；自定义仍保留张数', async () => {
    const { patched } = runPatch()
    const start = patched.indexOf('const submit = async (yxJob) => {')
    const end = patched.indexOf('\n\t\t\t(0, react.useEffect)(() => {\n\t\t\t\tconst outcome = sessionState.outcome;', start)
    assert.ok(start > 0 && end > start)
    const code = patched.slice(start, end)
    const { default: vm } = await import('node:vm')
    async function run({ yxJob, nativeComparison, nativeGif, storageFails, projectSwitched }) {
      const requests = []
      const records = []
      let settled
      const ctx = {
        AbortController, Date, yxProjectEpoch: 0, isGenerating: false, activeProfile: { configured: true },
        prompt: '仿真湿地', useGif: nativeGif, mode: 'generate', references: [],
        frameCount: 2, frameDuration: 1000, comparisonEnabled: nativeComparison, comparisonTargets: [],
        canvasSurfaceRef: { current: 'preview' }, session: { start: () => true, settle: (_c, value) => { settled = value } },
        setError: () => {}, STUDIO_ROUTE: '/local-stub', provider: 'openai-compat', requestModel: 'safe-stub',
        ratio: '16:9', selectedQuality: '1K', selectedResolution: undefined, selectedGenerationQuality: 'medium',
        watermarkCapability: { status: 'unsupported' }, count: 4, workspace: undefined,
        fetch: async (_url, options) => { requests.push(JSON.parse(options.body)); if (projectSwitched) ctx.yxProjectEpoch++; return { ok: true } },
        readStudioBody: async () => ({ attachment: { attachmentId: 'fixture1' }, prompt: '仿真湿地', provider: 'safe-stub', model: 'stub', createdAt: 1 }),
        persistGalleryRecord: async (record) => { records.push(record); return !storageFails },
        imageVersionKey: (id) => id, hasSubscriptionRatioMismatch: () => false, t: (key) => key,
        messageOf: (error) => error.message, yxJob,
      }
      await vm.runInNewContext(code + '\nsubmit(yxJob);', ctx)
      return { requests, records, settled }
    }
    const material = await run({ yxJob: { yxMaterial: true, projectId: 'project-a' }, nativeComparison: true, nativeGif: true })
    assert.equal(material.requests.length, 1)
    assert.equal(material.requests[0].count, 1)
    assert.ok(!Object.hasOwn(material.requests[0], 'output'))
    assert.equal(material.records.length, 1)
    assert.equal(material.records[0].projectId, 'project-a')
    assert.equal(material.settled.view.selected.id, 'fixture1')
    const unavailable = await run({ yxJob: { yxMaterial: true, projectId: 'project-a' }, storageFails: true })
    assert.equal(unavailable.settled.notice, 'gallerySaveFailed')
    assert.equal(unavailable.settled.view.selected.historyFailed, true)
    assert.ok(!material.settled.view.selected.historyFailed)
    assert.match(patched, /historyFailed: selected\.historyFailed/)
    assert.equal(unavailable.settled.view.selected.id, 'fixture1')
    const switched = await run({ yxJob: { yxMaterial: true, projectId: "project-a" }, projectSwitched: true })
    assert.equal(switched.settled, undefined, "late result must not populate the new canvas")
    assert.equal(switched.records[0].projectId, "project-a", "preserve original project history")
    const custom = await run({})
    assert.equal(custom.requests[0].count, 4)
    assert.equal(custom.records.length, 0)
  })

  test('重复运行是幂等的', () => {
    const { second } = runPatch()
    assert.match(second, /already patched/)
  })
})
