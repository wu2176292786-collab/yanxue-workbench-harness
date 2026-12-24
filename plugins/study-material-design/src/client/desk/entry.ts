export const OPEN_DESK = 'study:open-material-desk'
export function openDesk(projectId: string | null, rowId?: string) {
  window.dispatchEvent(new CustomEvent(OPEN_DESK, { detail: { projectId, rowId } }))
}
let requested: {projectId:string; rowId?:string} | undefined
export function requestDesk(event: Event) {
  const id = (event as CustomEvent).detail?.projectId
  const row = (event as CustomEvent).detail?.rowId
  // 空字符串是无效的显式目标，不能让残缺的提议回退到用户当前项目。
  if (row !== undefined) {
    requested = typeof id === 'string' && typeof row === 'string' ? {projectId:id,rowId:row} : {projectId:''}
  } else {
    requested = typeof id === 'string' ? {projectId:id} : undefined
  }
}
export function takeDeskTarget() {
  const target = requested
  requested = undefined
  return target
}
