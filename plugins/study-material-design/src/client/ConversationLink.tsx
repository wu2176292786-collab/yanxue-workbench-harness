import {useEffect,useRef,useState} from 'react'
type Verify = (id:string, live:()=>boolean, attach:boolean, expected?:string,automatic?:boolean)=>Promise<{projectId:string}>

// Viewing an old conversation must never bind it to a different project.
export function ConversationLink({id,project}:{id:string;project:string}) {
  const [state,show]=useState<'checking'|'ready'|'unbound'|'error'>('checking')
  const [message,explain]=useState('')
  const seq=useRef(0)
  async function inspect(attach=false) {
    const ticket=++seq.current
    const live=()=>ticket===seq.current
    show('checking')
    explain('')
    try{
      const verify=(window as Window & {__studyExpertProject?:Verify}).__studyExpertProject
      if(!verify)throw Error('项目服务未就绪')
      const target=await verify(id,live,attach,project,!attach)
      if(live()) {
        show(target.projectId===project?'ready':'error')
        if(attach)window.dispatchEvent(new Event('study:workspace-changed'))
      }
    }catch(error){
      if(!live())return
      const reason=error instanceof Error?error.message:'暂时无法核对项目'
      show(!attach&&reason==='尚未关联，请核对当前项目'?'unbound':'error')
      explain(reason)
    }
  }
  useEffect(()=>{
    const update=()=>{void inspect()}
    update()
    window.addEventListener('study:workspace-changed',update)
    return ()=>{++seq.current;window.removeEventListener('study:workspace-changed',update)}
  },[id,project])
  if(state==='ready'||state==='checking')return <span className="inkLink" role="status">{state==='ready'?'已关联':'核对中'}</span>
  return <button type="button" className="inkLink" title={message} onClick={()=>void inspect(state==='unbound')}>
    {state==='unbound'?'关联当前项目':'重新核对'}</button>
}
