import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildFixtureDeck } from './fixture.ts'
import { openDeck, readPartText } from '../src/deck-file.ts'
import { parseSpTreeDirectElements } from '../src/kernel/pptxXmlSurgicalEditor.ts'
import { replaceEmbeddedPng } from '../src/kernel/stage-image.ts'

test('replacing an embedded PNG adds a private relationship and only alters the selected picture', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yx-stage-img-'))
  try {
    const file = join(dir, 'test.pptx')
    await buildFixtureDeck(file)
    const deck = await openDeck(file)
    const part = deck.slides[0]
    const xml = await readPartText(deck.zip, part.slidePath)
    const rels = await readPartText(deck.zip, part.relsPath)
    const original = parseSpTreeDirectElements(xml).elements
    const idx = original.find(el => el.tag === 'p:pic')!.idx
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJElEQVR4nGM4q2xDU8QwasGoBaMWjFowasGoBaMWjFowNCwAANv6hC64CEb4AAAAAElFTkSuQmCC', 'base64')
    await assert.rejects(() => replaceEmbeddedPng(deck.zip, xml, rels, idx, Buffer.from('not PNG')), /PNG/)
    await assert.rejects(() => replaceEmbeddedPng(deck.zip, xml, rels, original[0].idx, png), /嵌入/)
    const edited = await replaceEmbeddedPng(deck.zip, xml, rels, idx, png)
    assert.ok(edited)
    const after = parseSpTreeDirectElements(edited.slideXml).elements
    assert.equal(after.length, original.length)
    for (const el of original) {
      if (el.idx === idx) {
        assert.equal(after[el.idx].rawXml.replace(/r:embed="rIdStudio[\w]+"/, el.rawXml.match(/r:embed="[^"]+"/)![0]), el.rawXml)
      } else assert.equal(after[el.idx].rawXml, el.rawXml)
    }
    assert.equal(edited.relsXml.replace(/<Relationship Id="rIdStudio[^>]+\/>/, ''), rels)
    assert.match(edited.media, /^ppt\/media\/studio-[a-f\d]{64}\.png$/)
    assert.deepEqual(edited.png, png)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
