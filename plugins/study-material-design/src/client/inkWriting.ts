// Tint the newest graphemes without wrapping the host's markdown or delaying its stream.
const paper='[data-conversation-scroll] [data-chat-flow-kind="assistant-step"] div[data-streaming]'
const markdown='[class$="_markdown"]'
const ignore='pre,code,button,svg,math,[aria-hidden=true],[data-turn-process-inline],[data-markdown-variant]'
const tones=['#ad9c75','#968663','#717858','#506b50','#365944','#264b3a']
export const writingCSS=tones.map((color,i)=>'::highlight(study-ink-'+i+'){color:'+color+'}').join('\n')

export function installWriting(){
  if(typeof Highlight==='undefined'||!CSS.highlights||typeof Intl.Segmenter==='undefined')return ()=>{}
  const quiet=matchMedia('(prefers-reduced-motion: reduce)')
  const buckets=tones.map((_,i)=>{
    const h=new Highlight()
    CSS.highlights.set('study-ink-'+i,h)
    return h
  })
  const segments=new Intl.Segmenter('zh',{granularity:'grapheme'})
  const active=new Map<HTMLElement,{tail:string;watch:MutationObserver}>()
  const traces=new Map<StaticRange,number>()
  const dirty=new Set<HTMLElement>()
  let frame=0
  function clear(){
    for(const h of buckets)h.clear()
    traces.clear()
  }
  function draw(time:number){
    frame=0
    for(const h of buckets)h.clear()
    for(const [range,start] of traces){
      const age=Math.floor((time-start)/35)
      if(age>=tones.length||!range.startContainer.isConnected||range.endOffset>range.endContainer.nodeValue!.length)traces.delete(range)
      else buckets[Math.max(0,age)].add(range)
    }
    if(traces.size)frame=requestAnimationFrame(draw)
  }
  function update(root:HTMLElement,initial=false){
    const state=active.get(root)
    if(!state)return
    const block=root.querySelector<HTMLElement>(':scope > div > '+markdown+':last-child')
    if(!block)return
    const walker=document.createTreeWalker(block,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{
      acceptNode:n=>n instanceof Element?n.matches(ignore)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_SKIP:NodeFilter.FILTER_ACCEPT
    })
    // Only examine the trailing text, even for a long report.
    const nodes:Text[]=[]
    let text=''
    for(let n=walker.lastChild();n&&text.length<144;n=walker.previousNode()){
      if(!(n instanceof Text))continue
      nodes.unshift(n)
      text=n.data.slice(-144)+text
    }
    const old=state.tail
    state.tail=text.slice(-80)
    if(initial||quiet.matches||document.hidden||!text||!window.getSelection()?.isCollapsed)return
    // Markdown may rebuild a paragraph when a closing delimiter arrives.
    const common=old?text.lastIndexOf(old):-1
    if(old&&common<0)return
    const added=text.slice(common<0?0:common+old.length)
    if(!added||added.length>64)return
    const start=performance.now()
    let offset=added.length
    for(const node of nodes.reverse()){
      if(offset<=0)break
      const at=Math.max(0,node.length-offset)
      const part=node.data.slice(at)
      const chars=Array.from(segments.segment(part))
      for(let k=0;k<chars.length;k+=2){
        // React replaces text.data while streaming. Live Ranges would collapse on every append.
        const range=new StaticRange({startContainer:node,startOffset:at+chars[k].index,
          endContainer:node,endOffset:at+(chars[k+2]?.index??part.length)})
        traces.set(range,start+Math.min(90,k*15))
      }
      offset-=node.length
    }
    if(!frame)frame=requestAnimationFrame(draw)
  }
  let scan=0
  function flush(){
    scan=0
    for(const root of dirty)update(root)
    dirty.clear()
  }
  function sync(initial=false){
    for(const [root,state] of active){
      if(root.isConnected&&root.matches(paper))continue
      for(const range of traces.keys())if(root.contains(range.startContainer))traces.delete(range)
      state.watch.disconnect()
      active.delete(root)
      dirty.delete(root)
    }
    if(!active.size)clear()
    for(const root of document.querySelectorAll<HTMLElement>(paper)){
      if(active.has(root))continue
      const watch=new MutationObserver(()=>{
        dirty.add(root)
        if(!scan)scan=requestAnimationFrame(flush)
      })
      active.set(root,{tail:'',watch})
      watch.observe(root,{childList:true,characterData:true,subtree:true})
      update(root,initial)
    }
  }
  const observer=new MutationObserver(records=>{
    for(const r of records){
      if(r.type==='attributes'||(active.size&&r.removedNodes.length&&Array.from(active.keys()).some(n=>!n.isConnected))||
        Array.from(r.addedNodes).some(n=>n instanceof HTMLElement&&(n.hasAttribute('data-streaming')||n.querySelector('div[data-streaming]')))){
        sync()
        break
      }
    }
  })
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-streaming']})
  sync(true)
  quiet.addEventListener('change',clear)
  document.addEventListener('visibilitychange',clear)
  return ()=>{
    observer.disconnect()
    for(const {watch} of active.values())watch.disconnect()
    cancelAnimationFrame(frame)
    cancelAnimationFrame(scan)
    quiet.removeEventListener('change',clear)
    document.removeEventListener('visibilitychange',clear)
    clear()
    buckets.forEach((_,i)=>CSS.highlights.delete('study-ink-'+i))
  }
}
