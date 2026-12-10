/** 字号限制与宿主 theme 服务一致（text 10-22px）。 */
export const SETTINGS_FONT_MIN = 10
export const SETTINGS_FONT_MAX = 22

export function clampFontSize(px: number): number {
  return Math.min(SETTINGS_FONT_MAX, Math.max(SETTINGS_FONT_MIN, Math.round(px)))
}
