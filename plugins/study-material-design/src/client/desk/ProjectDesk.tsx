import {useState} from 'react'
import {DeskContext,type DeskIntent,type DeskContextValue} from './context.tsx'
import {DesignSlot} from './DesignSlot.tsx'

export function ProjectDesk(props:Omit<DeskContextValue,'intent'|'setIntent'>&{startBoard?:boolean}) {
  const [intent,setIntent] = useState<DeskIntent>(props.proposalRowId ? 'brief':props.startBoard?'workspace':'single')
  return <DeskContext.Provider value={{...props,intent,setIntent}}><DesignSlot/></DeskContext.Provider>
}
