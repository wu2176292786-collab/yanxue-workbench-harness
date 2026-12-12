import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// InputBar in dsh-client-ui-conversation 0.2.3-alpha.3. Share its existing
// disabled gate across the editor, Enter and Send. Keep the workspace picker
// and the owner's block reason when either already has control of the bar.
const edits = [
  ['const historyOpen=useSession(s=>s.openState===`open`)??false;',
    'const openState=useSession(s=>s.openState);const historyOpen=openState===`open`;'],
  ['const disabled=removed||inert||!live||blocked!==void 0;',
    'const restoring=sessionId!==void 0&&!removed&&!inert&&blocked===void 0&&!historyOpen;const disabled=restoring||removed||inert||!live||blocked!==void 0;'],
  ['const placeholderText=placeholder??(disabled?',
    'const placeholderText=restoring?(openState===`error`?`会话加载失败，正在自动重试…`:`正在加载，请稍候…`):placeholder??(disabled?'],
  // On first mount and editor replacement, bind Enter in the same commit as
  // the Lexical root, before the browser can paint an editable textbox.
  ['(0,react.useEffect)(()=>{if(editor===null||keyboard===void 0)return;return installDraftKeymap(editor,keyboard,gate)},[editor,keyboard])',
    '(0,react.useLayoutEffect)(()=>{if(editor===null||keyboard===void 0)return;return installDraftKeymap(editor,keyboard,gate)},[editor,keyboard])'],
]

export function patchComposerGuard(source) {
  if (edits.every(([, after]) => source.split(after).length === 2)) return source
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2 || source.includes(after)) throw new Error('会话输入框版本与补丁不匹配')
    source = source.replace(before, after)
  }
  return source
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2]
  writeFileSync(path, patchComposerGuard(readFileSync(path, 'utf8')))
}
