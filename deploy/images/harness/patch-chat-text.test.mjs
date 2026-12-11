import assert from 'node:assert/strict'
import test from 'node:test'
import { patchChatText, patchConversationText, visibleAssistantText } from './patch-chat-text.mjs'

const tail = 'time:end.event.time,closing,branchUnavailable:;onBranch:forkAllowed?()=>{forkAt(data.seq)}'
const marker = ']<]minimax[>'
const call = marker + '<invoke name="study_planning_update">' +
  marker + '[<expectedRevision>1' + marker + '[</expectedRevision>' + marker + '[</invoke>'

test('every streaming prefix stays clean, including split sentinels and XML tags', () => {
  for (let i = 0; i <= call.length; i++) {
    assert.equal(visibleAssistantText('正在整理。' + call.slice(0, i), true), '正在整理。')
  }
})

test('replay preserves prose around repeated calls and hides truncated payloads', () => {
  assert.equal(visibleAssistantText('前' + call + '中' + call + '后', false), '前中后')
  assert.equal(visibleAssistantText(call.replace('<invoke', '[<invoke'), false), '')
  assert.equal(visibleAssistantText('字面量 ' + marker + ' 示例', false), '字面量 ' + marker + ' 示例')
  assert.equal(visibleAssistantText(call.slice(0, -3), false), '')
})

test('ordinary XML, Markdown and literal final brackets are preserved', () => {
  const prose = '字段 <expectedRevision>，示例 <invoke name="example"/> 和 [资料](url) ]'
  assert.equal(visibleAssistantText(prose, false), prose)
})

test('bundle patch is idempotent and rejects changed or ambiguous renderer anchors', () => {
  const source = tail + '"message.branchUnavailable":`仅可从已完成轮次的最后一条消息分支`;MarkdownText,{text:block.text,streaming,labels,fileMentions:mentions'
  const patched = patchChatText(source)
  assert.match(patched, /text:yxVisibleAssistantText\(block.text,streaming\)/)
  assert.equal(patchChatText(patched), patched)
  assert.throws(() => patchChatText(''))
  assert.throws(() => patchChatText(source + source))
  assert.throws(() => patchChatText(patched + source))
})

test('只移除行内版本赋值，保留字段说明', () => {
  assert.equal(visibleAssistantText('已保存（`expectedRevision = 1`），请核对。', false), '已保存，请核对。')
  assert.equal(visibleAssistantText('expectedRevision 字段', true), 'expectedRevision 字段')
})
test('移除动词式版本控制解说，保留正常的修订讨论', () => {
  assert.equal(visibleAssistantText('已保存。下次修改时 expectedRevision 填 6。请继续。', false), '已保存。下次修改时 请继续。')
  assert.equal(visibleAssistantText('提交时把 expectedRevision 设为 2 即可。', false), '提交时把  即可。')
  assert.equal(visibleAssistantText('`expectedRevision` 更新为 4。', false), '')
  assert.equal(visibleAssistantText('好了。expectedRevision 填 3。文件已经保存。', false), '好了。文件已经保存。')
  assert.equal(visibleAssistantText('文档的修订版本已经更新过了。', false), '文档的修订版本已经更新过了。')
  assert.equal(visibleAssistantText('这个字段表示文档的修订次数。', false), '这个字段表示文档的修订次数。')
})
test('移除写入机制解说，保留用户操作建议', () => {
  assert.equal(visibleAssistantText('已收到。行程与预算分两次写入（避免整批被拒）。请核对。', false), '已收到。请核对。')
  assert.equal(visibleAssistantText('材料分组送审可以避免整批被拒。', false), '材料分组送审可以避免整批被拒。')
})
test('只移除独立的准备调用行', () => {
  assert.equal(visibleAssistantText('已整理。\n正在准备调用…\n请查看。', true), '已整理。\n请查看。')
  assert.equal(visibleAssistantText('系统正在准备调用车辆。', false), '系统正在准备调用车辆。')
})

test('分支按钮与回复使用相同的中文操作提示', () => {
  const raw = '仅可从已完成轮次的最后一条消息分支'
  const patched = patchChatText(tail + `"message.branchUnavailable":\`${raw}\`;MarkdownText,{text:block.text,streaming,labels,fileMentions:mentions`)
  assert.ok(patched.includes(`"message.branchUnavailable":\`${visibleAssistantText(raw, false)}\``))
  assert.match(visibleAssistantText(raw, false), /请等回复完成/)
})
test('工具卡与行内裸句不再显示内部调用状态，保留有宾语的句子', () => {
  const next = patchConversationText('"row.preparing":`正在准备调用`')
  assert.equal(patchConversationText(next), '"row.preparing":`准备中`')
  for (const prefix of ['study_trip_submit_document\n', '安排：']) {
    assert.equal(visibleAssistantText(prefix + '正在准备调用', false), prefix)
    assert.equal(visibleAssistantText(prefix + '正在准备调用车辆', false), prefix + '正在准备调用车辆')
  }
})

test('upstream failed tail omits the branch callback and both inaccessible-branch hints', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../../../runtime/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js', import.meta.url), 'utf8')
  const patched = patchChatText(source)
  assert.equal(patchChatText(patched), patched)
  assert.ok(patched.includes('failed:end.event.data.reason.kind===`error`'))
  assert.ok(patched.includes('onBranch:forkAllowed&&!data.failed?()=>{forkAt(data.seq)}:void 0'))
  assert.ok(patched.includes('onBranch!==void 0&&branchUnavailable&&'))
})
