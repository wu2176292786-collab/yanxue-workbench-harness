import {createRoot} from 'react-dom/client'
import {DeskEntry} from './src/client/desk/DeskEntry.tsx'
import {useRef} from 'react'
function Shell(){
  const help=useRef<HTMLDialogElement>(null)
  return <><DeskEntry select={()=>help.current?.showModal()} trial={<button onClick={()=>help.current?.showModal()} title="试用说明">本地试用 · 说明</button>}>
    <p>这里只开放物料设计台。可在「AI 生图」里使用原图像工作台的模型。</p>
  </DeskEntry>
  <dialog ref={help} style={{maxWidth:420,border:'1px solid #cfdbdc',borderRadius:16,color:'#173939',padding:26,lineHeight:1.75}}>
    <h2 style={{margin:'0 0 8px'}}>本地试用</h2>
    <p>在「工作区」拖动、并排比较，再决定成品尺寸。双击原稿，在「属性」编辑文字、字号、位置和颜色。</p>
    <p>模型画进图片的字需要用「改图」替换。想随时改日期和校名，生图时选「主副标题入画」。</p>
    <p>示例项目和排版保存在本机。确认后才把所列内容和改图参考发送给模型，按真实账单扣积分。离线可继续排版。</p>
    <p>自由画板用于试排。正式条幅须在项目内完成校对、定稿和印刷检查。</p>
    <button onClick={()=>help.current.close()} style={{font:'inherit',background:'#145e51',color:'white',border:0,borderRadius:7,padding:'6px 20px'}}>继续设计</button>
  </dialog></>
}
createRoot(document.getElementById('root')!).render(<Shell/>)
