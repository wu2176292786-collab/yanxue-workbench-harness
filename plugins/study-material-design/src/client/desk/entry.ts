export const OPEN_DESK = 'study:open-material-desk'
// 只记本标签页停留的位置，刷新后回到原处。读取失败时按首次进入处理。
const VIEW='desk.view.v1'
export type DeskView={projectId?:string;intent?:string;itemId?:string}
export function deskView():DeskView|undefined {
  try {return JSON.parse(sessionStorage.getItem(VIEW) ?? 'null') ?? undefined} catch {return undefined}
}
export function rememberView(view:DeskView|undefined) {
  try {
    if (view) sessionStorage.setItem(VIEW,JSON.stringify(view))
    else sessionStorage.removeItem(VIEW)
  } catch { /* 存储不可用时不恢复位置 */ }
}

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
