/**
 * docx extractor tests — builds a minimal valid .docx in-test (real zip
 * container with deflate-compressed document.xml, correct CRC32 and central
 * directory), plus corrupt-input rejection.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';

const { extractDocxText, DocxError } = await import('../src/extract/docx.ts');
const { listZipEntries, extractZipEntry } = await import('../src/extract/zip.ts');

/** CRC32 (IEEE) — the polynomial table zip uses. */
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a minimal zip: entries = [{name, data(Buffer)}], deflate-compressed. */
function buildZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // method deflate
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0, 12); // date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra len
    parts.push(local, nameBuf, compressed);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(compressed.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cen, nameBuf]));
    offset += 30 + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

function buildDocx(documentXml) {
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0"?><Types/>', 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
  ]);
}

test('zip: lists entries and extracts deflate content round-trip', () => {
  const zip = buildZip([{ name: 'hello.txt', data: Buffer.from('你好 zip 世界', 'utf8') }]);
  const entries = listZipEntries(zip);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'hello.txt');
  assert.equal(extractZipEntry(zip, 'hello.txt').toString('utf8'), '你好 zip 世界');
  assert.equal(extractZipEntry(zip, 'missing.txt'), null);
});

test('zip: rejects non-zip input', () => {
  assert.throws(() => listZipEntries(Buffer.from('not a zip at all')), /not a zip/);
});

test('docx: extracts paragraphs, breaks, tabs, entities and table cells', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>湿地观鸟自然探索研学营活动方案</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">组织方：阳光实验小学</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>时间：2026年4月12日</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>上午</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>湿地生态导览</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t>人数：120人 &amp; 导师8人 &lt;满员&gt; &#x2713;</w:t></w:r></w:p>
</w:body></w:document>`;
  const text = extractDocxText(buildDocx(xml));
  assert.ok(text.includes('湿地观鸟自然探索研学营活动方案'));
  assert.ok(text.includes('组织方：阳光实验小学'));
  assert.ok(text.includes('时间：2026年4月12日'));
  assert.ok(text.includes('上午\t湿地生态导览') || (text.includes('上午') && text.includes('湿地生态导览')));
  assert.ok(text.includes('人数：120人 & 导师8人 <满员> ✓'));
  // no xml tags survive
  assert.ok(!text.includes('<w:'), `tags leaked: ${text.slice(0, 200)}`);
});

test('docx: rejects corrupt input with docx_invalid-shaped error', () => {
  assert.throws(() => extractDocxText(Buffer.from('definitely not a zip')), DocxError);
  // valid zip without word/document.xml
  const zipNoDoc = buildZip([{ name: 'other.xml', data: Buffer.from('<x/>') }]);
  assert.throws(() => extractDocxText(zipNoDoc), /document\.xml/);
});

test('pdf: extracts text from a hand-built uncompressed content stream', async () => {
  const { extractPdfText } = await import('../src/extract/pdf.ts');
  // Minimal PDF: one literal-string Tj (ASCII) — no compression, no CIDs.
  const content = 'BT /F1 24 Tf 100 700 Td (Hello Yanxue) Tj ET';
  const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] >> endobj
3 0 obj << /Type /Page /Contents 4 0 R >> endobj
4 0 obj << /Length ${content.length} >>
stream
${content}
endstream
endobj
trailer << >>
%%EOF`;
  const result = extractPdfText(Buffer.from(pdf, 'latin1'));
  assert.ok(result.text.includes('Hello Yanxue'), `got: ${result.text}`);
});

test('pdf: hex glyphs decode through a merged ToUnicode CMap', async () => {
  const { extractPdfText } = await import('../src/extract/pdf.ts');
  const { deflateSync } = await import('node:zlib');
  // CMap mapping CID 0x0001 → 你 U+4F60, 0x0002 → 好 U+597D
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
2 beginbfchar
<0001> <4F60>
<0002> <597D>
endbfchar
endcmap
end`;
  const content = 'BT /F1 24 Tf 100 700 Td <0001> Tj <0002> Tj ET';
  const cmapData = deflateSync(Buffer.from(cmap, 'latin1'));
  const contentData = deflateSync(Buffer.from(content, 'latin1'));
  const pdf = `%PDF-1.4
5 0 obj << /Length ${cmapData.length} /Filter /FlateDecode >>
stream
${cmapData.toString('latin1')}
endstream
endobj
4 0 obj << /Length ${contentData.length} /Filter /FlateDecode >>
stream
${contentData.toString('latin1')}
endstream
endobj
trailer << >>
%%EOF`;
  const buf = Buffer.from(pdf, 'latin1');
  const result = extractPdfText(buf);
  assert.equal(result.text.trim(), '你好', `got: ${JSON.stringify(result.text)}`);
  assert.equal(result.partial, false);
});

test('pdf: wide CID codes stay whole when the font CMap also maps their low bytes', async () => {
  const { extractPdfText } = await import('../src/extract/pdf.ts');
  // WPS-style subset: the same ToUnicode maps ASCII bytes (<001C> → "9",
  // <0010> → "-") and the two-byte glyph <1C10> → "无". Width selection must
  // compare coverage, not mapped-character count: splitting into two ASCII
  // glyphs yields more characters but corrupts the text.
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
3 beginbfchar
<0010> <002D>
<001C> <0039>
<1C10> <65E0>
endbfchar
endcmap
end`;
  const content = 'BT /FT12 24 Tf 100 700 Td <1C10> Tj ET';
  const pdf = `%PDF-1.4
3 0 obj << /Type /Page /Contents 4 0 R /Resources << /Font << /FT12 5 0 R >> >> >> endobj
4 0 obj << /Length ${content.length} >>
stream
${content}
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >> endobj
6 0 obj << /Length ${cmap.length} >>
stream
${cmap}
endstream
endobj
%%EOF`;
  const result = extractPdfText(Buffer.from(pdf, 'latin1'));
  assert.equal(result.text.trim(), '无');
  assert.equal(result.stats.unmappedGlyphs, 0);
  assert.equal(result.partial, false);
});

test('pdf: empty/image-only input reports partial honestly', async () => {
  const { extractPdfText } = await import('../src/extract/pdf.ts');
  const result = extractPdfText(Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF', 'latin1'));
  assert.equal(result.partial, true);
  assert.equal(result.text, '');
});
