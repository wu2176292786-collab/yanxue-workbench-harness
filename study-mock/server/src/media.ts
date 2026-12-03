/**
 * Image metadata helpers kept after the generation pipeline was retired.
 * Only the asset center needs them: encoded dimensions for PNG/JPEG uploads.
 * No decoding, no resampling, no Chrome.
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function isPng(bytes: Buffer): boolean {
  return bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE);
}

export function isJpeg(bytes: Buffer): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** Cheap width/height probe without decoding pixels (PNG only). */
export function pngDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (!isPng(bytes) || bytes.length < 24 || bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Walk length-delimited JPEG segments to the frame header (SOFn). */
export function jpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (!isJpeg(bytes)) return null;
  let pos = 2;
  while (pos < bytes.length) {
    if (bytes[pos++] !== 0xff) return null;
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (marker === 0xd9) return null;
    if (!marker || marker === 0xd8 || pos + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(pos);
    if (length < 2) return null;
    const end = pos + length;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8 || pos + 7 > bytes.length) return null;
      const height = bytes.readUInt16BE(pos + 3);
      const width = bytes.readUInt16BE(pos + 5);
      return width && height ? { width, height } : null;
    }
    if (end > bytes.length) return null;
    pos = end;
  }
  return null;
}
