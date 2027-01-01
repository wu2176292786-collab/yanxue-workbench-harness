/**
 * T5 解析管线测试（离线、无外部依赖）：合成 PDF / DOCX / XLSX / TXT / CSV
 * fixtures，覆盖 worker 线程、损坏/加密 vs 扫描件、截断、超时、解压守卫
 * （声明撒谎 + 缩小预算）、PDF inflate 上限。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, deflateSync } from 'node:zlib';

const { parseSource } = await import('../src/bid/parse/parse.ts');
const { guardZip, ZipLimitError } = await import('../src/bid/parse/zip-guard.ts');
const { extractXlsxText } = await import('../src/bid/parse/xlsx.ts');
const { extractPdfText } = await import('../src/extract/pdf.ts');
const { ZipError } = await import('../src/extract/zip.ts');
const { runParse } = await import('../src/bid/parse/worker.ts');

// ---------- fixtures ----------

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

/**
 * Minimal zip builder. `declaredSize` / `method` allow crafting lying bombs.
 * entries: [{ name, data: Buffer, method?: 0|8, declaredSize?: number }]
 */
function buildZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data, method = 8, declaredSize } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = method === 0 ? data : deflateRawSync(data);
    const crc = crc32(data);
    const declared = declaredSize ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, compressed);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(compressed.length, 20);
    cen.writeUInt32LE(declared, 24);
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

function buildDocx(paragraphs) {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0"?><Types/>', 'utf8') },
    { name: '_rels/.rels', data: Buffer.from('<?xml version="1.0"?><Relationships/>', 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(xml, 'utf8') },
  ]);
}

function buildXlsx() {
  const workbook = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="招标清单" sheetId="1" r:id="rId1"/><sheet name="评分" sheetId="2" r:id="rId2"/></sheets></workbook>`;
  const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
  const shared = `<?xml version="1.0"?><sst count="3"><si><t>货物名称</t></si><si><t>数量 &amp; 单位</t></si><si><r><t>研学</t></r><r><t>课程</t></r></si></sst>`;
  const sheet1 = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>备注</t></is></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>120</v></c></row><row r="3"><c r="A3" t="b"><v>1</v></c><c r="B3" t="str"><v>总计</v></c></row></sheetData></worksheet>`;
  const sheet2 = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1"><v>10</v></c><c r="B1"><v>20</v></c></row></sheetData></worksheet>`;
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0"?><Types/>', 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(rels, 'utf8') },
    { name: 'xl/sharedStrings.xml', data: Buffer.from(shared, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet1, 'utf8') },
    { name: 'xl/worksheets/sheet2.xml', data: Buffer.from(sheet2, 'utf8') },
  ]);
}

/** Build a minimal structurally valid PDF-1.4 with one text-show stream. */
function buildPdf({ content, encrypted = false, noEof = false } = {}) {
  const stream = content ?? 'BT /F1 12 Tf 72 720 Td (Tender document for study tour services 2026 edition) Tj ET';
  const objs = [];
  objs.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objs.push(`2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`);
  objs.push(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n`);
  objs.push(`4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj\n`);
  objs.push(`5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
  const head = '%PDF-1.4\n';
  let body = head;
  const offsets = [];
  for (const o of objs) {
    offsets.push(body.length);
    body += o;
  }
  const xrefPos = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${encrypted ? ' /Encrypt 6 0 R' : ''} >>\nstartxref\n${xrefPos}\n`;
  if (!noEof) body += '%%EOF\n';
  return Buffer.from(body, 'latin1');
}

// ---------- zip guard ----------

test('zip-guard: 声明值超单条预算直接拒绝', () => {
  const zip = buildZip([{ name: 'word/document.xml', data: Buffer.alloc(4096, 0x41) }]);
  assert.throws(() => guardZip(zip, { maxEntryBytes: 1024 }), ZipLimitError);
});

test('zip-guard: 声明值累计超总量预算直接拒绝', () => {
  const zip = buildZip([
    { name: 'a.xml', data: Buffer.alloc(80, 0x41) },
    { name: 'b.xml', data: Buffer.alloc(80, 0x42) },
  ]);
  assert.throws(() => guardZip(zip, { maxEntryBytes: 100, maxTotalBytes: 120 }), ZipLimitError);
});

test('zip-guard: 声明撒谎（声明 5 字节、实际 256KiB）预算内按尺寸不符拒绝，超预算按实际解压拒绝', () => {
  const zip = buildZip([{ name: 'word/document.xml', data: Buffer.alloc(256 * 1024, 0x41), declaredSize: 5 }]);
  // 声明层会放行（5 字节），必须靠实际解压 maxOutputLength 拦住
  assert.throws(() => guardZip(zip, { maxEntryBytes: 1024, maxTotalBytes: 4096 }), ZipLimitError);
  // 默认预算下（256KiB 远小于 40MiB）虽未超限，但声明尺寸与实际不符 → 视为损坏容器拒绝
  assert.throws(() => guardZip(zip), ZipError);
});

test('zip-guard: 声明撒谎 + 实际总量超限也拒绝', () => {
  const zip = buildZip([
    { name: 'a.xml', data: Buffer.alloc(3000, 0x41), declaredSize: 1 },
    { name: 'b.xml', data: Buffer.alloc(3000, 0x42), declaredSize: 1 },
  ]);
  assert.throws(() => guardZip(zip, { maxEntryBytes: 100 * 1024, maxTotalBytes: 4000 }), ZipLimitError);
});

test('zip-guard: stored(method 0) 条目按实际字节计入预算', () => {
  const zip = buildZip([{ name: 'a.bin', data: Buffer.alloc(2000, 1), method: 0 }]);
  assert.throws(() => guardZip(zip, { maxEntryBytes: 1024 }), ZipLimitError);
  assert.equal(guardZip(zip, { maxEntryBytes: 2048 }).length, 1);
});

// ---------- xlsx ----------

test('xlsx: 共享串/内联串/布尔/数字/多工作表 + 列号补 \\t', () => {
  const text = extractXlsxText(buildXlsx());
  const lines = text.split('\n');
  assert.equal(lines[0], '## 工作表：招标清单');
  assert.equal(lines[1], '货物名称\t数量 & 单位\t备注');
  assert.equal(lines[2], '研学课程\t\t120');
  assert.equal(lines[3], 'TRUE\t总计');
  assert.ok(text.includes('\n\n## 工作表：评分\n10\t20'));
});

// ---------- parseSource ----------

test('parse: 有效 PDF → ready，含文本与行数', async () => {
  const out = await parseSource('pdf', buildPdf());
  assert.equal(out.status, 'ready');
  assert.equal(out.parser, 'pdf');
  assert.match(out.markdown, /Tender document for study tour services/);
  assert.equal(out.lineCount, out.markdown.split('\n').length);
  assert.equal(out.parseError, null);
});

test('parse: 结构完整但无文字的 PDF → needs_ocr（扫描件）', async () => {
  const out = await parseSource('pdf', buildPdf({ content: 'BT /F1 12 Tf 72 720 Td () Tj ET' }));
  assert.equal(out.status, 'needs_ocr');
  assert.equal(out.markdown, null);
  assert.equal(out.parseError.code, 'bid_needs_ocr');
  assert.match(out.parseError.message, /扫描/);
});

test('parse: 损坏 PDF → failed，消息说明已损坏', async () => {
  const out = await parseSource('pdf', Buffer.from('%PDF-1.4\ngarbage without eof', 'latin1'));
  assert.equal(out.status, 'failed');
  assert.equal(out.parseError.code, 'bid_parse_failed');
  assert.equal(out.parseError.detail, 'corrupt_pdf');
  assert.match(out.parseError.message, /损坏/);
});

test('parse: 非 PDF 字节伪装成 pdf → failed corrupt', async () => {
  const out = await parseSource('pdf', Buffer.from('hello world not a pdf'));
  assert.equal(out.status, 'failed');
  assert.equal(out.parseError.detail, 'corrupt_pdf');
});

test('parse: 加密 PDF → failed，消息说明已加密', async () => {
  const out = await parseSource('pdf', buildPdf({ encrypted: true }));
  assert.equal(out.status, 'failed');
  assert.equal(out.parseError.code, 'bid_parse_failed');
  assert.equal(out.parseError.detail, 'encrypted_pdf');
  assert.match(out.parseError.message, /加密/);
});

test('parse: DOCX 经 worker 线程解析 → ready', async () => {
  const out = await parseSource('docx', buildDocx(['第一章 招标公告', '项目名称：研学实践基地']));
  assert.equal(out.status, 'ready');
  assert.equal(out.parser, 'docx');
  assert.match(out.markdown, /第一章 招标公告/);
  assert.match(out.markdown, /研学实践基地/);
});

test('parse: DOCX 缺失 word/document.xml → failed invalid_doc', async () => {
  const zip = buildZip([{ name: 'hello.txt', data: Buffer.from('not a docx') }]);
  const out = await parseSource('docx', zip);
  assert.equal(out.status, 'failed');
  assert.equal(out.parseError.code, 'bid_parse_failed');
  assert.equal(out.parseError.detail, 'invalid_doc');
});

test('parse: XLSX 经 worker 线程解析 → ready', async () => {
  const out = await parseSource('xlsx', buildXlsx());
  assert.equal(out.status, 'ready');
  assert.equal(out.parser, 'xlsx');
  assert.match(out.markdown, /## 工作表：招标清单/);
  assert.match(out.markdown, /货物名称\t数量 & 单位\t备注/);
});

test('parse: 超单条预算（41MiB stored）的 DOCX 在 worker 内被守卫拒绝', async () => {
  const big = Buffer.alloc(41 * 1024 * 1024, 0x41); // 41MiB zeros, stored (no deflate cost)
  const zip = buildZip([{ name: 'word/document.xml', data: big, method: 0 }]);
  const out = await parseSource('docx', zip);
  assert.equal(out.status, 'failed');
  assert.equal(out.parseError.code, 'bid_parse_limit');
  assert.equal(out.parseError.detail, 'limit');
  assert.match(out.parseError.message, /上限|预算/);
});

test('parse: TXT 去 BOM、CRLF→LF；CSV 原样保留', async () => {
  const txt = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('第一行\r\n第二行\r\n', 'utf8')]);
  const out = await parseSource('text', txt);
  assert.equal(out.status, 'ready');
  assert.equal(out.markdown, '第一行\n第二行\n');
  assert.equal(out.lineCount, 3);
  const csv = await parseSource('csv', Buffer.from('名称,数量\n课程,3', 'utf8'));
  assert.equal(csv.markdown, '名称,数量\n课程,3');
  assert.equal(csv.parser, 'csv');
});

test('parse: 超长文本被截断并警告', async () => {
  const out = await parseSource('text', Buffer.from('甲'.repeat(500), 'utf8'), { maxMarkdownChars: 100 });
  assert.equal(out.status, 'ready');
  assert.equal(out.markdown.length, 100);
  assert.equal(out.lineCount, 1);
  assert.ok(out.parseError.warnings.some((w) => w.includes('截断')));
});

test('parse: 超时 → failed bid_parse_timeout', async () => {
  const out = await parseSource('pdf', buildPdf(), { timeoutMs: 1 });
  assert.equal(out.status, 'failed');
  assert.equal(out.parseError.code, 'bid_parse_timeout');
  assert.match(out.parseError.message, /超时/);
});

test('pdf: Flate 流解压超硬上限被拒（不 OOM、不抛异常）', () => {
  // ~70MiB of zeros deflates to ~70KiB; inflating must hit maxOutputLength (64MiB).
  const bomb = deflateSync(Buffer.alloc(70 * 1024 * 1024, 0));
  const head = Buffer.from('%PDF-1.4\n4 0 obj\n<< /Length ' + bomb.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1');
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  const pdf = Buffer.concat([head, bomb, tail]);
  const res = extractPdfText(pdf);
  assert.equal(res.text, '');
  assert.equal(res.stats.streams, 0);
  assert.equal(res.partial, true);
});


test('P1-06：损坏 DOCX（word/document.xml 非 XML）与无工作表 XLSX 在 worker 被拒，不得 ready', () => {
  const brokenDocx = buildZip([{ name: 'word/document.xml', data: Buffer.from('broken') }]);
  const r1 = runParse('docx', brokenDocx);
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'invalid_doc');

  const emptyXlsx = buildZip([{ name: 'xl/workbook.xml', data: Buffer.from('<workbook/>') }]);
  const r2 = runParse('xlsx', emptyXlsx);
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'invalid_doc');

  // 复评 P1-06：有 document 起止标签但 XML 嵌套损坏（缺失闭合标签）也必须拒绝
  const misnested = buildZip([{ name: 'word/document.xml', data: Buffer.from('<w:document><w:body><w:p><w:r><w:t>正文</w:document>') }]);
  const r3 = runParse('docx', misnested);
  assert.equal(r3.ok, false, '嵌套损坏的 DOCX 不得 ready');
  assert.equal(r3.code, 'invalid_doc');
});
