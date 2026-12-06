import type { ExecutionState } from '../shared/types.ts'
import type { Artifact } from './model.ts'
import type { ProjectAsset, ProjectMaterialStatus } from './data.ts'

export interface Piece { key: string; materialId: string | null; versions: Artifact[]; shown: Artifact | null; material?: ProjectMaterialStatus; asset?: ProjectAsset }

export function piecesOf(exec: ExecutionState | null | undefined, artifacts: Artifact[], planned: string[], projectMaterials: ProjectMaterialStatus[] = [], projectAssets: ProjectAsset[] = []): Piece[] {
  const byMaterial = new Map<string, Artifact[]>()
  const loose: Artifact[] = []
  for (const a of artifacts) {
    if (a.materialId) byMaterial.set(a.materialId, [...byMaterial.get(a.materialId) ?? [], a])
    else loose.push(a)
  }
  const kv = exec?.decisions.keyVisual?.taskId
  const pick = (versions: Artifact[]) => versions.find(v => v.id === kv) ?? versions.filter(v => v.state === 'succeeded').at(-1) ?? versions.at(-1) ?? null
  const order = [...new Set([...planned, ...byMaterial.keys()])]
  return [...order.map(materialId => {
    const versions = byMaterial.get(materialId) ?? []
    const material = projectMaterials.find(m => m.materialId === materialId && m.status === 'done' && m.assetId)
    const asset = material?.assetId ? projectAssets.find(a => a.id === material.assetId) : undefined
    return { key: materialId, materialId, versions, shown: pick(versions), material, asset }
  }), ...loose.map(a => ({ key: a.id, materialId: null, versions: [a], shown: a }))]
}
