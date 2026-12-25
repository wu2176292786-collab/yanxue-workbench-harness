import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { applyBuiltinPluginControls } from './plugin-controls.mjs'

function manifest() {
  return {
    dependencies: {
      'dsh-study-rag': 'link:../../../plugins/study-rag',
      'dsh-study-radar': 'link:../../../plugins/study-radar',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', 'dsh-study-rag', 'dsh-study-radar'],
      },
    },
  }
}

describe('applyBuiltinPluginControls', () => {
  test('removes disabled builtin bundles and their dependency links', () => {
    const pkg = manifest()
    const removed = applyBuiltinPluginControls(pkg, { disabledPlugins: ['dsh-study-rag'] })
    assert.deepEqual(removed, ['dsh-study-rag'])
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-study-radar'])
    assert.equal(pkg.dependencies['dsh-study-rag'], undefined)
    assert.equal(pkg.dependencies['dsh-study-radar'], 'link:../../../plugins/study-radar')
  })

  test('missing catalog field is a no-op', () => {
    const pkg = manifest()
    assert.deepEqual(applyBuiltinPluginControls(pkg, {}), [])
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-study-rag', 'dsh-study-radar'])
    assert.equal(pkg.dependencies['dsh-study-rag'], 'link:../../../plugins/study-rag')
  })

  test('unknown disabled names do not invent bundles or crash', () => {
    const pkg = manifest()
    assert.deepEqual(applyBuiltinPluginControls(pkg, { disabledPlugins: ['dsh-not-installed'] }), [])
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-study-rag', 'dsh-study-radar'])
  })
})

test('灰度镜像不能带着缺失、停用或被分发包替换的专家依赖启动', async () => {
  const { assertExpertCatalog } = await import('./plugin-controls.mjs')
  const dependencies = Object.fromEntries(['experts','material-design','planning','execution-canvas','manual'].map(n => ['dsh-study-'+n,'link']))
  const pilot = {dependencies, dsh:{profile:{bundles:Object.keys(dependencies)}}}
  assert.doesNotThrow(() => assertExpertCatalog(manifest(), null))
  const env = {YX_EXPERT_PROFILE:'study-experts', YX_STUDY_API_BASE:'http://study-pilot:8896', YX_TENANT_TOKEN:'mock'}
  assert.doesNotThrow(() => assertExpertCatalog(pilot, {plugins:[], models:[{}]},env))
  for (const changed of [{YX_TENANT_TOKEN:''},{YX_STUDY_API_BASE:'http://study-backend:8896'},{YX_EXPERT_PROFILE:'study-lite'}])
    assert.throws(() => assertExpertCatalog(pilot,{plugins:[]},{...env,...changed}),/隔离/)
  assert.throws(() => assertExpertCatalog(pilot,null), /目录/)
  assert.throws(() => assertExpertCatalog(pilot,{plugins:[{name:'dsh-study-planning'}]}), /替换/)
  assert.throws(() => assertExpertCatalog(pilot,{plugins:[],disabledPlugins:['dsh-study-experts']}), /停用/)
})
