import { current, type DeskItem } from './items.ts'

export function sampleName(item:DeskItem) {
  return String(item.number).padStart(3,'0')+'-'+item.name+'-第'+current(item).version+'版-审稿.png'
}
