// Synthetic data only. Build a valid approval in memory, never submit it or queue work.
import { randomUUID } from 'node:crypto'
import { loadImageCapabilities } from '../../study-mock/server/src/templates/image-capabilities.ts'
import { buildStudioPrompt } from '../../study-mock/server/src/studio/service.ts'
import { approveRun, dispatchInput, generationKey, withGenerationKey } from '../../study-mock/server/src/studio/sheet.ts'

export function fixtureApproval(row, {background = true} = {}) {
  const model = 'offline'
  const ratios = ['3:4']
  const { materialId, values, style, extra, size, rev } = row.specs.studio
  const built = buildStudioPrompt({
    materialId, model, ratios, values, style, extra, sizeIndex: size.index, fillFromProject: false,
  }, { capabilities: loadImageCapabilities(), facts: {}, visualSpec: null, scenePlan: null })
  const { aspectRatio, exactRatio, visualSpecRevision, prompt } = built
  const at = Date.now()
  const [approval] = approveRun([row], {
    rows: [{ rowId: row.id, expectedRevision: rev }], model, ratios, useHero: false, background, unitPrice: 0,
  }, 'user', randomUUID(), at)
  const key = generationKey({ materialId, prompt, aspectRatio, exactRatio, model,
    visualSpecRevision, heroAssetId: null, unitPrice: 0 })
  const approved = { ...row, specs: withGenerationKey(approval.specs, key) }
  const { spec, run } = dispatchInput(approved, 'agent')
  return { approved, spec, run, request: { at, by: 'agent', aspectRatio, exactRatio, model, visualSpecRevision } }
}
