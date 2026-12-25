import type {DeskDoc} from './api.ts'

export async function downloadDesk(doc:DeskDoc,route:string,payload:Record<string,unknown>,filename:string,signal:AbortSignal) {
  const request = (check = {})=>fetch('/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk/'+route,{
    method:'POST',credentials:'same-origin',cache:'no-store',signal,redirect:'error',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({...payload,...check,actorId:doc.access.actorId,revision:doc.revision})
  })
  const response = await request()
  if (!response.ok) {
    const problem = await response.json().catch(()=>null)
    throw Error(problem?.message || '下载失败，请刷新后重试')
  }
  const blob = await response.blob()
  signal.throwIfAborted()
  if (route==='press/pdf' && blob.type!=='application/pdf') throw Error('PDF 格式异常，请重新下载')
  if (!blob.size || (route==='sample' && blob.type!=='image/png')) throw Error('文件异常，请重新下载')
  if (route==='bundle') {
    const expected = payload.mode==='final' ? 'text/csv' : 'application/zip'
    if (blob.type.split(';')[0]!==expected) throw Error('交付文件格式异常，请重新下载')
  }
  if (route==='bundle' || route==='sample') {
    // 在本地创建可下载链接之前，再次检查传输期间的权限和内容变更。
    const verified = await request({verifyOnly:true})
    if (verified.status!==204) throw Error('下载期间权限或版本已变化，已中止交付')
    signal.throwIfAborted()
  }
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.href = url
  link.download = filename
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
