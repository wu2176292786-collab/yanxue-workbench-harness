/**
 * evals.yml 的静态约束：live 作业在缺密钥时绝不能给出绿色信号。
 * 背景：GitHub Actions 没有 neutral 出路（exit 78 失效、运行中的 check run 不能改结论、
 * job 级 if 跳过显示 Success），所以约定是「没配密钥就失败，并说明这是配置缺失」。
 * 这个测试防止有人图省事把跳过逻辑改回去。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const workflow = readFileSync(new URL('../.github/workflows/evals.yml', import.meta.url), 'utf8')

test('缺密钥的分支必须失败，不能是绿色跳过', () => {
  const keyStep = workflow.split('- name: 检查模型密钥')[1]
  assert.ok(keyStep, '密钥检查步骤存在')
  assert.match(keyStep, /exit 1/, '缺密钥必须以非零退出')
  assert.doesNotMatch(keyStep, /exit 0/, '缺密钥路径不能有任何成功退出的出口')
  assert.match(keyStep, /配置缺失/, '失败信息必须说明这是配置缺失而不是评测退步')
})

test('真实评测和记录保存只在密钥配置后才跑', () => {
  for (const step of ['uses: actions/checkout', '- name: 真实模型评测', '- name: 安装并构建']) {
    const index = workflow.indexOf(step)
    assert.ok(index > 0, `${step} 存在`)
    const region = workflow.slice(index, index + 300)
    assert.match(region, /configured == 'true'/, `${step} 必须以密钥配置为前提`)
  }
  // 注释里允许解释为什么不能 neutral，但密钥检查步骤本身不能依赖这些机制。
  const keyStep2 = workflow.split('- name: 检查模型密钥')[1]
  assert.doesNotMatch(keyStep2, /conclusion=neutral/, '不依赖不存在的 neutral 机制')
})
