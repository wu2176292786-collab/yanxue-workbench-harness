import {getAuthUser} from './apiClient.ts'
import type {Workspace} from './types.ts'

// Only a preference. Resolve every time against the signed-in member's fresh list.
function key() { return 'study:current-space:'+(getAuthUser()?.id ?? 'session') }
export function chooseSpace(id: string) {
  try { sessionStorage.setItem(key(), id) } catch { /* private browsing */ }
}
export function currentSpace(list: Workspace[], wanted?:string|null) {
  if (!wanted) {
    try { wanted = sessionStorage.getItem(key()) } catch { /* private browsing */ }
  }
  return list.find(w=>w.id===wanted) ?? list.find(w=>w.kind==='team') ?? list[0] ?? null
}
