/**
 * PPTX 东亚字体后处理。
 *
 * 背景：OOXML 的字体分 latin/ea/cs 三个槽，中文字符走 ea 槽。
 * pptxgenjs 的 fontFace 只写 <a:latin>，ea 槽空缺时：
 * - PowerPoint/WPS 会回退到主题东亚字体（通常没问题）
 * - LibreOffice 等环境回退链不全，中文直接变豆腐块（实测）
 * 后处理为每个带 latin 的 rPr/defRPr 补上同名的 <a:ea typeface>，
 * 交付文件在任何环境的东亚字体行为都明确、可预期。
 */
import JSZip from 'jszip'
import { readFileSync, writeFileSync } from 'node:fs'

export async function embedEastAsianFont(pptxPath: string): Promise<void> {
  const zip = await JSZip.loadAsync(readFileSync(pptxPath))
  const targets = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
  let patched = 0
  for (const name of targets) {
    let xml = await zip.file(name)!.async('string')
    // 在 <a:latin typeface="X"/> 后补 <a:ea typeface="X"/>（若紧随其后的不是已有 ea）
    const before = xml
    // latin 标签可能带 pitchFamily/charset 等属性，要匹配整个标签再补 ea
    xml = xml.replace(/<a:latin typeface="([^"]+)"[^>]*\/>/g, (match, face: string, offset: number) => {
      const rest = xml.slice(offset + match.length, offset + match.length + 60)
      if (rest.startsWith('<a:ea ')) return match
      return `${match}<a:ea typeface="${face}"/>`
    })
    if (xml !== before) {
      zip.file(name, xml)
      patched++
    }
  }
  const out = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  writeFileSync(pptxPath, out)
  console.log(`  东亚字体槽已补: ${patched}/${targets.length} 页`)
}
