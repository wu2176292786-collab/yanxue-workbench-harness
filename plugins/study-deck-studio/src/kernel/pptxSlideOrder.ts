// Adapted from YanxueAgent. Deleted/reordered slides make the filename number unreliable.
import type JSZip from 'jszip'

const slideNumber = (file: string) => Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(file)?.[1])
const attr = (xml: string, name: string) => new RegExp('\\s' + name + '\\s*=\\s*(["\'])(.*?)\\1').exec(xml)?.[2] ?? ''

export function sortedSlideFilePaths(zip: JSZip) {
  return Object.keys(zip.files).filter(file => Number.isFinite(slideNumber(file))).sort((a,b) => slideNumber(a) - slideNumber(b))
}

function part(slidePath: string, displayIndex: number, rId = '', sldId = '') {
  const relsPath = slidePath.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels'
  return { slidePath, displayIndex, rId, sldId, relsPath, slideFileNo: slideNumber(slidePath) }
}
export type OrderedSlidePart = ReturnType<typeof part>

export async function getOrderedSlideParts(zip: JSZip): Promise<OrderedSlidePart[]> {
  const [pres, rels] = await Promise.all(['ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels']
    .map(file => zip.file(file)?.async('string') ?? ''))
  const targets = new Map<string, string>()
  for (const [rel] of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const path = attr(rel, 'Target').replace(/^\/+/, '').replace(/^slides\//, 'ppt/slides/')
    if (attr(rel, 'Type').endsWith('/slide') && Number.isFinite(slideNumber(path)) && zip.file(path)) targets.set(attr(rel, 'Id'), path)
  }
  const slides: OrderedSlidePart[] = []
  for (const [tag] of pres.matchAll(/<p:sldId\b[^>]*>/g)) {
    const id = attr(tag, 'r:id'), path = targets.get(id)
    if (id && path) slides.push(part(path, slides.length + 1, id, attr(tag, 'id')))
  }
  // Leave rId empty in fallback mode so paid workflows still require a verified sequence.
  return slides.length ? slides : sortedSlideFilePaths(zip).map((file, i) => part(file, i + 1))
}
