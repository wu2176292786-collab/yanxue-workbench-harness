import type { Design } from './items.ts'

type Palette = NonNullable<Design['palette']>
export const palettes: Record<NonNullable<Design['template']>, Palette> = {
  ridge:['#0b4561','#137879','#d9f2e6'],
  orbit:['#fff2d0','#fcb650','#142654'],
  folio:['#fff0cd','#f3b467','#9c392b']
}

// 旧稿未存色板，沿用旧版插图的油墨、强调色与纸色，不改变已锁定的画面。
const legacy: typeof palettes = {
  ridge:['#0b4561','#137879','#fff2cf'],
  orbit:['#fff0cd','#ee9e45','#142950'],
  folio:['#fff0cd','#f5c877','#a93e2a']
}
export const paletteOf = (design: Design) => design.palette ?? legacy[design.template ?? 'ridge']
