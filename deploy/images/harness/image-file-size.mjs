// Runs inside the pinned dsh-image-gen Host bundle before it reports a saved result.
export function fileSizeReceipt(generated, output) {
  const bytes = Buffer.from(generated.data.buffer, generated.data.byteOffset, generated.data.byteLength)
  let width, height
  let unit = 'px'
  if (generated.mediaType === 'image/png') {
    if (bytes.length >= 33 && bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452') {
      width = bytes.readUInt32BE(16)
      height = bytes.readUInt32BE(20)
    }
  } else if (generated.mediaType === 'image/svg+xml') {
    const source = bytes.toString('utf8')
    const header = /^\s*(?:(?:<\?xml[^?]*\?>|<!--[\s\S]*?-->)\s*)*<svg(?=\s|>)/.exec(source)
    const attrs = new Map()
    if (header) {
      const attr = /\s+([\w:.-]+)\s*=\s*(["'])(.*?)\2/gsy
      attr.lastIndex = header[0].length
      let match
      while ((match = attr.exec(source))) attrs.set(match[1], match[3])
    }
    const length = value => {
      const m = /^(\d+(?:\.\d+)?)(px|mm|cm|in|pt|pc)?$/.exec(value?.trim() ?? '')
      return m && Number(m[1]) * ({ px: 1, mm: 96/25.4, cm: 96/2.54, in: 96, pt: 96/72, pc: 16 }[m[2] ?? 'px'])
    }
    width = length(attrs.get('width'))
    height = length(attrs.get('height'))
    if (!(width && height)) {
      const box = attrs.get('viewBox')?.trim().split(/[\s,]+/).map(Number)
      if (box?.length === 4 && box.every(Number.isFinite)) {
        width = box[2]
        height = box[3]
        unit = 'viewBox 单位'
      }
    }
  } else return { output }
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
    return { output, notice: '未能从文件头确认尺寸，请勿把请求尺寸作为成品尺寸。' }
  }
  const actual = width + 'x' + height
  const reported = /\b(\d+)[x×](\d+)\b/i.exec(output)
  const mismatch = reported && (Number(reported[1]) !== width || Number(reported[2]) !== height)
  return {
    output: reported && unit === 'px' ? output.replace(reported[0], actual) : output,
    notice: '文件头实测 ' + actual + ' ' + unit + '。' + (mismatch ? '原回执尺寸 ' + reported[0] + '，请以文件为准。' : ''),
  }
}
