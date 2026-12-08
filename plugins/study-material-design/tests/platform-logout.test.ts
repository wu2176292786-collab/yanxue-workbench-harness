import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hitPlatformLogoutItem } from '../src/client/platform-logout.ts'
import { SHELL_CSS } from '../src/client/shell.css.ts'

function element(text: string, marked = false): HTMLElement {
  const el: any = {
    textContent: text,
    dataset: marked ? { studyPlatformLogout: '1' } : {},
  }
  el.closest = () => el
  return el as HTMLElement
}

test('platform logout takeover: 只接管宿主改标项，不劫走研学头像菜单', () => {
  assert.equal(hitPlatformLogoutItem(element('登录'))?.textContent, '登录')
  assert.equal(hitPlatformLogoutItem(element('退出登录')), null)
  assert.equal(hitPlatformLogoutItem(element('退出登录', true))?.textContent, '退出登录')

  const marked = element('退出登录', true)
  const child = { closest: () => marked } as unknown as HTMLElement
  assert.equal(hitPlatformLogoutItem(child), marked)
})

test('avatar menu stacking: 顶栏必须压住会话滚动层，菜单项才接得到点击', () => {
  const rule = SHELL_CSS.match(/\.st-top \{([^}]*)\}/)?.[1] ?? ''
  assert.match(rule, /position:relative/)
  assert.match(rule, /z-index:30/)
})
