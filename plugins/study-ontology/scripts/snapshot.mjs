// Regenerate only on explicit request. Normal builds use the committed, tenant-free snapshot.
import { execFileSync } from 'node:child_process'
import { writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const input = process.argv[2]
if (!input) throw Error('请指定本体工作树的根目录')
const root = resolve(input)
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
assert.equal(git('status', '--porcelain', '--', 'study-mock/server/src'), '', '本体来源有未提交的改动')
const sourceCommit = git('rev-parse', 'HEAD')
const source = (file) => pathToFileURL(resolve(root, 'study-mock/server/src/ontology', file)).href
delete process.env.YX_RATIO_PRIMARY
delete process.env.YX_RATIO_SECONDARY
const { buildOntology, validateOntology } = await import(source('registry.ts'))
const { emptyOverlay, optionalRuleKeys, tightenableActionKeys, L1_SCHOOL_REVIEW_MATERIALS } = await import(
  source('overlay.ts')
)
const registry = buildOntology()
assert.deepEqual(validateOntology(registry), { valid: true, errors: [] })
const { revision, updatedAt, ...settings } = emptyOverlay()
const overlay = {
  fields: Object.keys(settings),
  optionalRules: [...optionalRuleKeys()],
  approvalActions: [...tightenableActionKeys()],
  schoolReview: L1_SCHOOL_REVIEW_MATERIALS,
  provenance: ['OntologyOverlay', 'normalizeOverlay', 'effectiveOntology'].map((symbol) => ({
    kind: 'code',
    path: 'src/ontology/overlay.ts',
    symbol,
  })),
}
const data = JSON.stringify({ sourceCommit, registry, overlay }, null, 2) + String.fromCharCode(10)
assert.deepEqual(JSON.parse(data).registry, registry)
const file = new URL('../src/snapshot.json', import.meta.url)
if (process.argv.includes('--check')) assert.ok(readFileSync(file, 'utf8') === data, '快照与来源不一致')
else writeFileSync(file, data)
console.log(sourceCommit, registry.version, overlay.fields)
