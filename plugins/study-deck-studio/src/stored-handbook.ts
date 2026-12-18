import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDeckFromSource, DEFAULT_DECK_COPY } from './deck-generate.ts'
import { storedSource, remoteRenderBase, type StoredInput } from 'dsh-study-manual/document-api'
import type { DeckStudioConfig } from './tools.ts'

export async function generateStoredHandbook(args: StoredInput, config: DeckStudioConfig) {
  const { projectId, audience, expectedRevision, handbookVersion } = args
  // 本期远程链路只做 DOCX/PDF（计划 §2.3 / §5.5 补注）：PPTX 手册不在隔离渲染
  // 服务里。远程模式下给用户一个明确出口，不静默回退到实例内签名（实例也没有私钥）。
  if (remoteRenderBase()) {
    throw new Error('本期 PPT 手册制作暂未接入隔离渲染服务，请先制作 Word 或 PDF 手册。')
  }
  const { title, label, theme, sections, publish, pending } = await storedSource(args, config)
  // Never put new files in the legacy public directory, even transiently.
  const deckRoot = await mkdtemp(join(tmpdir(),'stored-deck-'))
  try {
    const result = await buildDeckFromSource({
      storedHandbook:true, deckRoot, fontFace:config.fontFace,
      filename:projectId + '-' + audience + '-v' + handbookVersion + '-r' + expectedRevision + '-' + randomUUID(),
      source:{ title, name:label, theme:theme || '研学实践',
        sections:sections.map(s => ({ title:s.heading, content:s.paragraphs.map(p => '- ' + p).join('\n') })),
        coverFacts:[['手册版本',String(handbookVersion)],['内容',pending]], warnings:[] },
      copy:{ ...DEFAULT_DECK_COPY, coverLabel:label, editionTag:'手册第 ' + handbookVersion + ' 版' },
    })
    const { deckPath, slideCount, warnings, outOfBoundsTextCount } = result
    const verified = await publish(await readFile(join(deckRoot, deckPath)), 'pptx')
    return { ...verified, slideCount, warnings:[...warnings,pending], outOfBoundsTextCount }
  } finally { await rm(deckRoot, { recursive:true, force:true }) }
}
