/** Offline integration: real PPTX generator, registered Cordis tools and HTTP routes, no model calls. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.ts'
import { openDeck, readPartText } from '../src/deck-file.ts'
import { buildFixtureDeck } from '../tests/fixture.ts'
import { buildSnapshot } from '../tests/proposal-fixture.ts'

const temp = await mkdtemp(join(tmpdir(), 'yx-native-stage-test-'))
const fakeSoffice = join(temp, 'container-soffice')
await writeFile(fakeSoffice, `#!/bin/sh
set -eu
exec docker run --rm --pull=never --network=none -v "$PWD:/work" -e HOME=/tmp --entrypoint soffice ppt-spike-render:latest -env:UserInstallation=file:///tmp/yx-office --headless --convert-to pdf --outdir /work /work/deck.pptx
`, { mode: 0o700 })
process.env.YX_PPT_SOFFICE ||= fakeSoffice
let backend, host
const serve = async handler => {
  const server = createServer(handler)
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return [server, 'http://127.0.0.1:' + server.address().port]
}
try {
  let planning = buildSnapshot()
  let base
  ;[backend, base] = await serve((req, res) => {
    if (req.url !== '/api/projects/p_test/planning') { res.writeHead(404).end('{}'); return }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(planning))
  })
  const tools = new Map()
  let route
  apply({
    tools: { register(tool) { tools.set(tool.name, tool) } },
    webServer: { register(r) { route = r.handler } },
    skills: { register() {} },
    effect(fn) { fn() },
  }, { deckRoot: temp, studyApiBase: base, fontFamily: 'Noto Sans CJK SC' })
  let url
  ;[host, url] = await serve(route)
  const call = (name, args) => tools.get(name).execute(args, {})
  const wrong = await call('study_generate_proposal_deck', { projectId: 'p_test', expectedRevision: planning.revision - 1 })
  assert.equal(wrong.error, 'planning_revision_conflict')
  const generated = await call('study_generate_proposal_deck', { projectId: 'p_test', expectedRevision: planning.revision })
  assert.equal(generated.ok, true, generated.text)
  assert.ok(generated.slideCount >= 7)
  const a = 'fixture-proposal'
  planning = { ...planning, artifacts: [{ artifactId: a, title: generated.title, url: generated.url, type: 'proposal', inputRevision: generated.inputRevision, stale: false, reviewStatus: 'draft' }] }
  const stage = url + '/study-deck/api/stage?project=p_test&artifact=' + a
  assert.equal((await fetch(stage.replace('p_test', 'p_unrelated'))).status, 404)
  assert.equal((await fetch(stage.replace(a, 'wrong-artifact'))).status, 404)
  const getStage = async () => {
    const res = await fetch(stage)
    const result = await res.json()
    assert.equal(res.status, 200, JSON.stringify(result))
    return result
  }
  const initial = await getStage()
  const page = 7
  const getImage = async info => {
    const res = await fetch(stage + '&page=' + page + '&version=' + info.version)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    const bytes = Buffer.from(await res.arrayBuffer())
    assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a')
    assert.ok(bytes.length > 1000)
    return bytes
  }
  const beforeImage = await getImage(initial)
  const deckPath = generated.deckPath
  const stageContext = { deckPath, totalPages: initial.pages, slideIndex: page, follow: true, visibleRatio: 1, observedAt: Date.now(), version: initial.version }
  const inspection = await call('study_inspect_slide', { deckPath, stageContext })
  assert.equal(inspection.pageSource, 'stage')
  assert.equal(inspection.slideIndex, page)
  const other = await call('study_inspect_slide', { deckPath, slideIndex: 1, stageContext })
  assert.equal(other.slideIndex, 1)
  const item = inspection.elements.find(e => e.tag === 'p:sp' && e.text.trim().length > 3 && e.runCount === 1)
  assert.ok(item, JSON.stringify(inspection.elements).slice(0, 1000))
  const previous = await openDeck(join(temp, deckPath))
  const points = { projectId: 'p_test', artifactId: a, stageVersion: initial.version }
  const patch = { changeSummary: 'edit only selected title', updateTexts: [{ idx: item.idx, newText: '只改此页 · 研学验收' }] }
  const originalBytes = await readFile(join(temp, deckPath))
  const wrongScope = await call('study_edit_slide', { deckPath, slideIndex: page, inspectionStamp: inspection.inspectionStamp,
    ...points, stageVersion: 'old', patch })
  assert.equal(wrongScope.error, 'stale_stage')
  const changed = await call('study_edit_slide', { deckPath, slideIndex: page, inspectionStamp: inspection.inspectionStamp, ...points, patch })
  assert.equal(changed.xmlChanged, true, changed.text)
  assert.notEqual(changed.deckPath, deckPath)
  assert.deepEqual(await readFile(join(temp, deckPath)), originalBytes)
  assert.equal((await getStage()).version, initial.version)
  const a2 = 'fixture-proposal-revision'
  planning = { ...planning, artifacts: [...planning.artifacts,
    { ...planning.artifacts[0], artifactId: a2, url: changed.url, title: changed.title }] }
  const updatedStage = stage.replace(a, a2)
  const updated = await (await fetch(updatedStage)).json()
  assert.notEqual(updated.version, initial.version)
  assert.equal((await fetch(updatedStage + '&page=7&version=' + initial.version)).status, 409)
  const imageAfter = await fetch(updatedStage + '&page=7&version=' + updated.version)
  assert.equal(imageAfter.status, 200)
  assert.notDeepEqual(Buffer.from(await imageAfter.arrayBuffer()), beforeImage)
  const next = await openDeck(join(temp, changed.deckPath))
  for (const slide of next.slides) {
    const afterXml = await readPartText(next.zip, slide.slidePath)
    const beforeXml = await readPartText(previous.zip, slide.slidePath)
    if (slide.displayIndex === page) assert.match(afterXml, /只改此页/)
    else assert.equal(afterXml, beforeXml)
  }
  const download = await fetch(url + changed.url, { cache: 'no-store' })
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), await readFile(join(temp, changed.deckPath)))
  const approved = { ...planning.artifacts[0], reviewStatus: 'approved' }
  planning = { ...planning, artifacts: [approved, planning.artifacts[1]] }
  assert.equal((await call('study_edit_slide', { deckPath, slideIndex: page, inspectionStamp: inspection.inspectionStamp, ...points, patch })).error, 'read_only_artifact')
  const undo = await call('study_undo_slide', { deckPath: changed.deckPath, slideIndex: page, projectId: 'p_test', artifactId: a2, stageVersion: updated.version })
  assert.equal(undo.ok, true, undo.text)
  assert.notEqual(undo.deckPath, changed.deckPath)
  const reversed = await openDeck(join(temp, undo.deckPath))
  for (const slide of previous.slides) assert.equal(await readPartText(reversed.zip, slide.slidePath), await readPartText(previous.zip, slide.slidePath))

  const fixture = 'pictured.pptx', pictureArtifact = 'pictured-proposal'
  await buildFixtureDeck(join(temp, fixture))
  planning = { ...planning, artifacts: [...planning.artifacts, { ...approved, reviewStatus: 'draft', artifactId: pictureArtifact, url: '/study-deck/files/' + fixture }] }
  const pictureStage = stage.replace(a, pictureArtifact)
  const pictured = await (await fetch(pictureStage)).json()
  const pics = await call('study_inspect_slide', { deckPath: fixture, slideIndex: 1 })
  const image = pics.elements.find(e => e.tag === 'p:pic')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJElEQVR4nGM4q2xDU8QwasGoBaMWjFowasGoBaMWjFowNCwAANv6hC64CEb4AAAAAElFTkSuQmCC', 'base64')
  const imageEndpoint = pictureStage.replace('/api/stage?', '/api/stage/attachment?') + '&version=' + pictured.version
  assert.equal((await fetch(imageEndpoint, { method: 'POST', headers: { 'content-type': 'image/png' }, body: png })).status, 403)
  const staged = await fetch(imageEndpoint, { method: 'POST', headers: { 'content-type': 'image/png', 'sec-fetch-site': 'same-origin' }, body: png })
  assert.equal(staged.status, 201, await staged.clone().text())
  const { attachment } = await staged.json()
  const edited = await call('study_edit_slide', { deckPath: fixture, slideIndex: 1, inspectionStamp: pics.inspectionStamp,
    artifactId: pictureArtifact, projectId: 'p_test', stageVersion: pictured.version,
    replacementImage: { idx: image.idx, attachment }, patch: { changeSummary: 'offline image replacement' } })
  assert.equal(edited.imageReplaced, true, edited.text)
  const unchangedPicture = await openDeck(join(temp, fixture)), swapped = await openDeck(join(temp, edited.deckPath))
  assert.equal(await readPartText(unchangedPicture.zip, unchangedPicture.slides[1].slidePath), await readPartText(swapped.zip, swapped.slides[1].slidePath))
  const pngPart = Object.keys(swapped.zip.files).find(k => k.startsWith('ppt/media/studio-'))
  assert.deepEqual(await swapped.zip.file(pngPart).async('nodebuffer'), png)
  const imageRevision = 'picture-revision'
  planning = { ...planning, artifacts: [...planning.artifacts, { ...planning.artifacts.at(-1), artifactId: imageRevision, url: edited.url }] }
  const nextPictureStage = pictureStage.replace(pictureArtifact, imageRevision)
  const picturedAfter = await (await fetch(nextPictureStage)).json()
  const getPng = async (root, version) => {
    const response = await fetch(root + '&page=1&version=' + version)
    assert.equal(response.status, 200)
    return Buffer.from(await response.arrayBuffer())
  }
  assert.notDeepEqual(await getPng(pictureStage, pictured.version), await getPng(nextPictureStage, picturedAfter.version))

  const secondUse = await call('study_edit_slide', { deckPath: fixture, slideIndex: 1, inspectionStamp: pics.inspectionStamp,
    artifactId: pictureArtifact, projectId: 'p_test', stageVersion: pictured.version,
    replacementImage: { idx: image.idx, attachment }, patch: { changeSummary: 'replay same upload' } })
  assert.equal(secondUse.error, 'invalid_attachment')

  console.log(`PASS: ${generated.slideCount} real slides; project lookup, slide 7 PNG, explicit priority, revision check, immutable text revision, unaffected pages, PNG upload and one-use replacement, refresh, PPTX download, versioned undo; 0 network image calls.`)
} finally {
  host?.closeAllConnections(); host?.close()
  backend?.closeAllConnections(); backend?.close()
  await rm(temp, { recursive: true, force: true })
}
