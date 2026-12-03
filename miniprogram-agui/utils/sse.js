// 把 wx.request 分块收到的字节解析成 AG-UI 事件（SSE `data:` 帧）。不依赖浏览器 API。
function utf8Decode(bytes) {
  let out = '', i = 0
  while (i < bytes.length) {
    const b = bytes[i++]
    if (b < 0x80) out += String.fromCharCode(b)
    else if (b < 0xe0) out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i++] & 0x3f))
    else if (b < 0xf0) out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f))
    else {
      const cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)
      const v = cp - 0x10000
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff))
    }
  }
  return out
}

function createSseParser(onEvent) {
  let pending = []
  let text = ''
  return function push(arrayBuffer) {
    const bytes = pending.concat(Array.from(new Uint8Array(arrayBuffer)))
    // 保留末尾不完整的 UTF-8 序列到下一块
    let cut = bytes.length
    for (let k = 1; k <= 3 && k <= bytes.length; k++) {
      const b = bytes[bytes.length - k]
      if ((b & 0xc0) === 0x80) continue
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
      if (need > k) cut = bytes.length - k
      break
    }
    pending = bytes.slice(cut)
    text += utf8Decode(bytes.slice(0, cut))
    let index
    while ((index = text.indexOf('\n\n')) >= 0) {
      const frame = text.slice(0, index)
      text = text.slice(index + 2)
      const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n')
      if (data) { try { onEvent(JSON.parse(data)) } catch (e) { onEvent({ type: 'PARSE_ERROR', raw: data }) } }
    }
  }
}

module.exports = { createSseParser }
