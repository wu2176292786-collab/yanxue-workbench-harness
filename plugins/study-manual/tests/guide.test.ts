/** 手册写作技能文件回归：frontmatter 完整（runtime 按 frontmatter 注册），且强制检索流程还在。
 *  这一节被删/改坏时 Agent 会退回全凭常识写手册，不报错、很难被发现——所以用测试钉住。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const guide = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'references', 'yanxue-manual-guide.md'),
  'utf8',
)

test('guide frontmatter 完整（name + description）', () => {
  assert.match(guide, /^---\nname: yanxue-manual-writing\ndescription: .+\n---\n/, 'frontmatter 必须在文件开头且字段齐全')
})

test('强制查智库流程存在且钉在动笔之前', () => {
  assert.ok(guide.includes('## 开工第二步：先查智库再动笔（强制，不可跳过）'), '强制检索章节缺失')
  const mandatory = guide.indexOf('## 开工第二步：先查智库再动笔')
  const skeleton = guide.indexOf('## 零、最小骨架')
  assert.ok(mandatory > 0 && skeleton > mandatory, '强制检索必须先于写作骨架')
})

test('强制检索的关键行为规则都在', () => {
  for (const snippet of [
    'study_rag_query',        // 工具名——写错则 Agent 不知道用什么查
    '每个主题只查一次',        // 防 20-60 秒重排的重复浪费
    '绝不许编造出处',          // 诚实红线
    '本次手册未参考研学智库',  // 工具不可用时的如实声明
    '素材库',                  // 智库是素材不是模板，格式以规范为准
  ]) {
    assert.ok(guide.includes(snippet), `缺少关键规则：「${snippet}」`)
  }
})

test('十章骨架表头仍在（防止误删正文）', () => {
  assert.ok(guide.includes('## 一、十章骨架'), '十章骨架章节缺失')
})
