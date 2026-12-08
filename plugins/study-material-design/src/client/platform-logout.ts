export const PLATFORM_SIGNIN_LABEL = '登录'
export const PLATFORM_SIGNOUT_LABEL = '退出登录'

/** 只接管宿主账号菜单里被改标的登录项；插件自己的头像菜单同名按钮不能算。 */
export function hitPlatformLogoutItem(node: unknown): HTMLElement | null {
  const el = (node as HTMLElement | null)?.closest?.('[role="menuitem"], button') as HTMLElement | null
  if (!el) return null
  const text = el.textContent?.trim()
  if (text === PLATFORM_SIGNIN_LABEL) return el
  return text === PLATFORM_SIGNOUT_LABEL && el.dataset.studyPlatformLogout === '1' ? el : null
}
