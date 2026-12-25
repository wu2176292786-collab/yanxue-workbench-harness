// Both groups use the same task-specific ceiling, including when an image is already approved.
const drafts: Record<string, string> = {
  'cost-estimator': 'study_generate_document',
  'planning-designer': 'study_planning_suggest',
  'course-designer': 'study_planning_update',
  'handbook-designer': 'study_planning_write_handbook',
  'safety-reviewer': 'study_planning_record_review',
}
export function pilotKind(role: string, name: string) {
  if (role === 'material-designer') return name === 'study_get_project' ? 'read' : undefined
  if (name === 'study_planning_get' ||
      (role === 'handbook-designer' && name === 'study_planning_get_handbook')) return 'read'
  if (drafts[role] === name) return name === 'study_generate_document' ? 'generate' : 'write'
}
export interface PilotBinding {
  session: string
  project: string
  rpc: string
  expires: number
  role: string
  expert: string | null
}
