import assert from 'node:assert/strict'
import test from 'node:test'
import { patchComposerGuard } from './patch-composer-guard.mjs'

const source = `function InputBar({sessionId, useSession, removed, inert, live, blocked, placeholder, react, editor, keyboard, gate, installDraftKeymap}) {
  const historyOpen=useSession(s=>s.openState===\`open\`)??false;
  const disabled=removed||inert||!live||blocked!==void 0;
  (0,react.useEffect)(()=>{if(editor===null||keyboard===void 0)return;return installDraftKeymap(editor,keyboard,gate)},[editor,keyboard]);
  const placeholderText=placeholder??(disabled?'暂不可用':'请输入');
  return {disabled, placeholderText};
}`

test('会话恢复前锁住输入，恢复后保留原有输入限制和提示', () => {
  const render = Function(`return (${patchComposerGuard(source)})`)()
  for (const [openState, extra, disabled, placeholderText] of [
    [undefined, {}, true, '正在加载，请稍候…'], ['cold', {}, true, '正在加载，请稍候…'],
    ['loading', { placeholder: '请输入' }, true, '正在加载，请稍候…'],
    ['error', {}, true, '会话加载失败，正在自动重试…'], ['open', {}, false, '请输入'],
    ['open', { live: false }, true, '暂不可用'], ['open', { removed: true }, true, '暂不可用'],
    ['cold', { inert: true, placeholder: '请选择工作区' }, true, '请选择工作区'],
    ['open', { blocked: {}, placeholder: '请选择模型' }, true, '请选择模型'],
  ]) {
    let bindings = 0
    const result = render({ sessionId: 'old', live: true, useSession: select => select({openState}),
      editor: {}, keyboard: {}, react: { useLayoutEffect: effect => effect() },
      installDraftKeymap: () => { bindings++ }, ...extra })
    assert.deepEqual(result, { disabled, placeholderText })
    assert.equal(bindings, 1)
  }
})

test('输入框补丁重复运行结果一致，锚点缺失或重复时报错', () => {
  const patched = patchComposerGuard(source)
  assert.equal(patchComposerGuard(patched), patched)
  assert.throws(() => patchComposerGuard(source.replace('installDraftKeymap(editor', 'bindKeys(editor')), /不匹配/)
  assert.throws(() => patchComposerGuard(source + source), /不匹配/)
})
