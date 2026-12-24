export const OPEN_DESK = 'study:open-material-desk'
export function openDesk(projectId: string | null) {
  window.dispatchEvent(new CustomEvent(OPEN_DESK, { detail: { projectId } }))
}
let requested: string | undefined
export function requestDesk(event: Event) {
  const id = (event as CustomEvent).detail?.projectId
  requested = typeof id === 'string' ? id : undefined
}
export function takeDeskTarget() {
  const id = requested
  requested = undefined
  return id
}
