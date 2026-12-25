import {useLayoutEffect,useRef,type ReactNode} from 'react'
import {X} from 'lucide-react'

export function DeskDialog({title,children,close,suit='',busy=false}:{
  title:string;children:ReactNode;close():void;suit?:string;busy?:boolean
}) {
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const el=ref.current!
    el.showModal()
    return ()=>el.close()
  },[])
  return <dialog ref={ref} className={'dw-dialog '+suit} aria-label={title}
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <header><h2>{title}</h2><button aria-label="关闭窗口" type="button" disabled={busy} onClick={close}><X size={18}/></button></header>
    <div className="dw-body">{children}</div>
  </dialog>
}
