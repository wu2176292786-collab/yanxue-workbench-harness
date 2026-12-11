import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clampFontSize } from '../src/client/pages/settings-utils.ts'

const indexSrc = readFileSync(new URL('../src/client/index.tsx', import.meta.url), 'utf8')
const settingsSrc = readFileSync(new URL('../src/client/pages/Settings.tsx', import.meta.url), 'utf8')
const shellSrc = readFileSync(new URL('../src/client/shell.tsx', import.meta.url), 'utf8')

test('设置入口：不再合成宿主快捷键，改为打开产品内设置页', () => {
  assert.ok(!indexSrc.includes("code: 'Comma'"), '原生设置快捷键 hack 必须移除')
  assert.match(indexSrc, /const openSettings = \(\) => select\('study-settings'\)/)
  assert.match(indexSrc, /page\('study-settings', StudySettingsPage/)
})

test('设置页只放真实控件：无 Agent 预设等开发者入口', () => {
  // JSX 文本/字符串字面量中不得出现 Agent 预设（注释里提及是允许的文档）
  const noComments = settingsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  assert.ok(!noComments.includes('Agent 预设'), 'UI 文案不得出现 Agent 预设')
  // 退出登录走统一 fetch 路径
  assert.match(settingsSrc, /fetch\('\/__yx\/logout', \{ method: 'POST'/)
})

test('设置页独立挂载积分入口，点击可通过共享组件打开概览', () => {
  const pill = readFileSync(new URL('../src/client/credits/CreditsPill.tsx', import.meta.url), 'utf8')
  assert.match(settingsSrc, /<CreditsPill variant="settings" \/>/)
  assert.match(pill, /variant === 'settings' \? <button[^>]*onClick=\{toggle\}/)
  assert.match(pill, /const toggle = [\s\S]*?openPanel\('overview'\)/)
  assert.match(pill, /open && anchor && createPortal/)
})

test('字号控件夹在宿主允许范围内（10-22）', () => {
  assert.equal(clampFontSize(5), 10)
  assert.equal(clampFontSize(30), 22)
  assert.equal(clampFontSize(15), 15)
  assert.equal(clampFontSize(14.6), 15)
})

test('侧栏设置按钮文案与产品内高亮', () => {
  assert.ok(!shellSrc.includes('主题、语言等设置'), '旧文案暗示跳原生设置，必须更新')
  assert.match(shellSrc, /aria-current=\{active === 'study-settings'/)
})
