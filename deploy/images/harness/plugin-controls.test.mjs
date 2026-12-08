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
