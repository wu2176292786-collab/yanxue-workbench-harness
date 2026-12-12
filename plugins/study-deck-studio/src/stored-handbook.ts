import { randomUUID } from 'node:crypto'
import { DeckFileError } from './deck-file.ts'
import { buildDeckFromSource, DEFAULT_DECK_COPY } from './deck-generate.ts'
import { fetchHandbookRender } from './planning-client.ts'
import type { DeckStudioConfig } from './tools.ts'

const chapters = {
  student: { intro: '课程简介', packing: '行前准备', schedule: '行程安排', tasks: '学习任务', safety: '安全须知', evaluation: '评价与反思' },
  teacher: { staffing: '带队分工', rollcall: '点名与集合', schedule: '行程安排', guidance: '教学指导', emergency: '应急处置', evaluation: '评价与复盘' },
}
type Input = { projectId: string; audience: keyof typeof chapters; expectedRevision: number; handbookVersion: number }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
function reject(): never {
  throw new DeckFileError('handbook_not_ready', '项目、手册版本或章节状态不符。请重新查看项目，补齐并核对后再制作。')
}
export async function generateStoredHandbook(args: Input, config: DeckStudioConfig) {
  const { projectId, audience, expectedRevision, handbookVersion } = args
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || !Number.isSafeInteger(handbookVersion) || handbookVersion < 1) reject()
  const data = await fetchHandbookRender(projectId, audience, { base: config.studyApiBase, fetchImpl: config.fetchImpl })
  if (!record(data) || data.projectId !== projectId || data.audience !== audience || data.revision !== expectedRevision ||
      data.version !== handbookVersion || data.ready !== true || !record(data.chapters) || !Array.isArray(data.keys)) reject()
  const entries = Object.entries(chapters[audience])
  const items = data.chapters
  const keys = data.keys
  if (keys.length !== entries.length || Object.keys(items).length !== entries.length) reject()
  const sections = entries.map(([key, title]) => {
    const item = items[key]
    if (!keys.includes(key) || !record(item) || item.stale !== false || typeof item.content !== 'string' || !item.content.trim()) reject()
    // Keep stored lines in order as editable paragraphs. Mixed Markdown tables would otherwise discard later tables.
    const content = item.content.split(/\r?\n/).filter(line => line.trim()).map(line => '- ' + line.trim()).join('\n')
    return { title, content }
  })
  const label = audience === 'student' ? '学生研学手册' : '教师带队手册'
  const theme = record(data.facts) && typeof data.facts.theme === 'string' ? data.facts.theme.trim() : ''
  const title = theme ? theme + ' · ' + label : label
  const result = await buildDeckFromSource({
    storedHandbook: true, deckRoot: config.deckRoot, fontFace: config.fontFace,
    filename: projectId + '-' + audience + '-v' + handbookVersion + '-r' + expectedRevision + '-' + randomUUID(),
    source: { title, name: label, theme: theme || '研学实践', sections, coverFacts: [['手册版本', String(handbookVersion)]], warnings: [] },
    copy: { ...DEFAULT_DECK_COPY, coverLabel: label, editionTag: '手册第 ' + handbookVersion + ' 版' },
  })
  const { deckPath, slideCount, warnings, outOfBoundsTextCount } = result
  return { projectId, audience, type: audience + '_handbook', inputRevision: expectedRevision, handbookVersion,
    title, deckPath, slideCount, warnings, outOfBoundsTextCount }
}
