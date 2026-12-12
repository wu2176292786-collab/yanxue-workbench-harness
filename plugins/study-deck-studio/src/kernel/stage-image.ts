/**
 * Narrow port of YanxueAgent's embedded-image surgery: the selected picture
 * gets its own relationship so a reused asset on another slide stays unchanged.
 * Pixel generation is deliberately outside this deterministic function.
 */
import { createHash } from 'node:crypto'
import type JSZip from 'jszip'
import { DeckFileError, readPartText } from '../deck-file.ts'
import { parseSpTreeDirectElements } from './pptxXmlSurgicalEditor.ts'

export async function replaceEmbeddedPng(zip: JSZip, slideXml: string, relsXml: string, idx: number, png: Buffer) {
  const refuse = (message: string): never => { throw new DeckFileError('invalid_slide_image', message) }
  if (png.length < 45 || png.length > 6 * 1024 * 1024 || png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR' ||
      png.readUInt32BE(16) < 1 || png.readUInt32BE(20) < 1 || png.readUInt32BE(16) * png.readUInt32BE(20) > 16_777_216 ||
      png.toString('hex', png.length - 12) !== '0000000049454e44ae426082') {
    refuse('请选一张完整的 PNG 图片（不超过 6 MB，像素数不超过 1677 万）。')
  }
  const element = parseSpTreeDirectElements(slideXml).elements.find(x => x.idx === idx)
  if (!element || element.tag !== 'p:pic') throw new DeckFileError('invalid_slide_image', '请先查看页面，再选一个已嵌入的图片。')
  const refs = [...element.rawXml.matchAll(/<a:blip\b[^>]*\br:embed="([\w.-]+)"/g)]
  if (refs.length !== 1 || /\br:link=/.test(element.rawXml)) refuse('这张图片不是可以原位替换的单一嵌入图片。')
  const original = Array.from(relsXml.matchAll(/<Relationship\b[^>]*\/>/g)).find((m) => m[0].match(/\bId="([^"]+)"/)?.[1] === refs[0]?.[1])?.[0]
  if (!original || !/\bType="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/image"/.test(original) ||
      /\bTargetMode=/.test(original) || !/<\/Relationships>\s*$/.test(relsXml)) refuse('这张图片的引用无法核对，未替换。')
  const originalTarget = original?.match(/\bTarget="\.\.\/media\/([\w.-]+)"/)?.[1]
  if (!originalTarget || !zip.file('ppt/media/' + originalTarget)) refuse('找不到原始嵌入图片。')
  const source = await zip.file('ppt/media/' + originalTarget)!.async('nodebuffer')
  if (source.equals(png)) return null
  const digest = createHash('sha256').update(png).digest('hex')
  const relStem = 'rIdStudio' + digest.slice(0, 16)
  let id = relStem
  for (let i = 1; relsXml.includes(`Id="${id}"`); i++) id = relStem + '_' + i
  const name = 'studio-' + digest + '.png'
  const media = 'ppt/media/' + name
  const types = await readPartText(zip, '[Content_Types].xml')
  if (!/<\/Types>\s*$/.test(types)) refuse('无法核对图片的文件格式记录。')
  let updatedTypes = types
  const hasPng = /<Default\b(?=[^>]*\bExtension="png")(?=[^>]*\bContentType="image\/png")[^>]*\/>/i.test(types)
  if (!hasPng && !types.includes(`PartName="/${media}"`)) {
    updatedTypes = types.replace('</Types>', `<Override PartName="/${media}" ContentType="image/png"/></Types>`)
  }
  const picture = element.rawXml.replace(/(<a:blip\b[^>]*\br:embed=")[\w.-]+(")/, '$1' + id + '$2')
  return {
    slideXml: slideXml.slice(0, element.start) + picture + slideXml.slice(element.end),
    relsXml: relsXml.replace('</Relationships>', `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${name}"/></Relationships>`),
    media, updatedTypes, png,
  }
}
