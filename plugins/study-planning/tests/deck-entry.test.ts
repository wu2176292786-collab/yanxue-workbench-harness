import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Artifact } from '../src/client/api.ts'
import type { StudioCtx } from '../src/client/Studio.tsx'
import { currentProposalDeck, isStageDeck, stageInfo } from '../src/client/deck-entry.ts'
import { registerTsx } from './load-tsx.ts'

const hooks = registerTsx()
const { ProposalStage } = await import('../src/client/stages/Proposal.tsx')
hooks.deregister()

function file(version: number, patch: Partial<Artifact> = {}): Artifact {
  return {
    artifactId: 'a_' + version, type: 'proposal', title: '湿地研学汇报 ' + version,
    url: '/study-deck/files/proposal-source-' + version + '.pptx', note: null,
    version, inputRevision: 3, reviewStatus: 'draft', createdBy: 'agent', createdAt: 1000 + version,
    stale: false, staleReason: null, ...patch,
  }
}

function proposal(artifacts: Artifact[]) {
  const ctx = { busy: false, snap: { persisted: true, projectId: 'p_demo', revision: 7, proposal: [], stages: [], artifacts } } as unknown as StudioCtx
  return renderToStaticMarkup(createElement(ProposalStage, { ctx }))
}

test('从项目已登记成果选最新有效方案稿；审核不影响下载，手册、外链和过期稿不能冒充当前稿', () => {
  const current = file(7, { reviewStatus: 'approved', url: '/study-deck/files/proposal-edit-test.pptx' })
  const ineligible = [
    file(10, { type: 'teacher_handbook' }), file(11, { url: null }), file(12, { stale: true }),
    file(13, { url: '/study-deck/files/p_demo-student-v2-r7-book.pptx' }),
    file(14, { url: 'https://example.invalid/report.pptx' }), file(15, { url: '/study-deck/files/report.pdf' }),
  ]
  assert.equal(currentProposalDeck([file(4), ...ineligible, current, file(5)]), current)
  assert.equal(currentProposalDeck(ineligible), undefined)
  assert.equal(currentProposalDeck([file(1, { createdBy: 'user' })])?.artifactId, 'a_1')
  const html = proposal(ineligible)
  assert.doesNotMatch(html, /当前方案 PPT|下载可编辑稿|美化整套 PPT|查询美化所需积分/)
  assert.match(html, /需重做/)
  assert.match(html, /旧文件仍可查看/)
})

test('首次渲染直接显示最新原稿下载；展播按需加载，其他文件不重复挂载美化入口', () => {
  const current = file(6)
  const html = proposal([file(2), current, file(9, { stale: true })])
  assert.equal(html.match(/当前方案 PPT/g)?.length, 1)
  assert.equal(html.match(/下载可编辑稿/g)?.length, 1)
  assert.equal(html.match(/查询美化所需积分/g)?.length, 1)
  assert.equal(html.split(current.url!).length - 1, 1)
  assert.ok(html.includes('href="' + current.url + '" download'))
  assert.ok(html.indexOf('下载可编辑稿') < html.indexOf('sp-modules'))
  assert.match(html, /其他方案文件/)
  assert.match(html, /打开展播/)
  assert.doesNotMatch(html, /演示文稿展播厅|美化整套 PPT|预计 .*积分/)
})

test('只信任已登记文件对应的真实页数与摘要；不把异常响应当成可报价的文稿', () => {
  const url = '/study-deck/files/%E6%B9%BF%E5%9C%B0.pptx'
  const metadata = { deckPath: '湿地.pptx', version: 'a'.repeat(64), pages: 24, editable: false }
  assert.deepEqual(stageInfo(metadata, url), metadata)
  for (const bad of [null, '/study-deck/files/.pptx', '/study-deck/files/%2e%2e%2Fx.pptx',
    '/study-deck/files/a%5cb.pptx', '/study-deck/files/a%3Fb.pptx', '/study-deck/files/%GG.pptx',
    '//study-deck/files/slides.pptx', 'https://example.invalid/study-deck/files/demo.pptx']) {
    assert.equal(isStageDeck(bad), false)
    assert.equal(stageInfo(metadata, bad), null)
  }
  for (const patch of [{ deckPath: '其他项目.pptx' }, { version: '旧稿' }, { editable: 1 },
    { pages: 0 }, { pages: -1 }, { pages: 1.5 }, { pages: '24' }, { pages: 181 }]) {
    assert.equal(stageInfo({ ...metadata, ...patch }, url), null)
  }
})
