import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDeckFromSource, DEFAULT_DECK_COPY } from './deck-generate.ts'
import { storedSource, type StoredInput } from '../../study-manual/src/stored-source.ts'
import type { DeckStudioConfig } from './tools.ts'

export async function generateStoredHandbook(args: StoredInput, config: DeckStudioConfig) {
  const { projectId, audience, expectedRevision, handbookVersion } = args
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
