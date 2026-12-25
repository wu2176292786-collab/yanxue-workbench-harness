import {useState} from 'react'
import {DeskContext,type DeskIntent,type DeskContextValue} from './context.tsx'
import {DesignSlot} from './DesignSlot.tsx'

export function ProjectDesk(props:Omit<DeskContextValue,'intent'|'setIntent'>) {
  const [intent,setIntent] = useState<DeskIntent>(props.proposalRowId ? 'brief':'single')
  return <DeskContext.Provider value={{...props,intent,setIntent}}><DesignSlot/></DeskContext.Provider>
}
