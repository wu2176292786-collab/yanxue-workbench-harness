process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
/**
 * 企业业务上下文中心测试的公用部分：租户凭据、建应用、multipart、现场生成 xlsx / docx 夹具。
 * 必须在导入任何 src/ 模块之前设置环境变量（config 在导入时求值）。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = '{{SECRET_ljgg1d7o}}';
process.env.AUTH_REQUIRED = 'false';

import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-context-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { JsonlContextStore } = await import('../src/context/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
export function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
export const A = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
export const B = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };
export const AGENT = { ...A, 'x-yx-actor': 'agent' };
export const LOCAL = {};

export function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-context-app-'));
  const build = () => buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    contextStore: new JsonlContextStore(join(dir, 'context.jsonl')),
    contextFilesDir: join(dir, 'context-files'),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const app = build();
  const call = (method, url, payload, headers = A) => app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  return { app, build, dir, call };
}

/** multipart/form-data 请求体；文件名按 UTF-8 字节写（和浏览器一致）。 */
export function multipart(file, fields = {}) {
  const boundary = `----yxtest${Math.random().toString(16).slice(2)}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n`, 'utf8'), Buffer.from(String(value), 'utf8'), Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type ?? 'application/octet-stream'}\r\n\r\n`, 'utf8'), file.data, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export const upload = (app, url, file, fields = {}, headers = A) => {
  const body = multipart(file, fields);
  return app.inject({ method: 'POST', url, headers: { ...headers, ...body.headers }, payload: body.payload });
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const col = (i) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));

/**
 * 现场生成 .xlsx：文字走 sharedStrings，数字是数值单元格；
 * cell 也可以是 { f: '公式', v: '缓存值' }（公式单元格，带缓存结果）或 { n: '6.222E+18' }（数值单元格，<v> 里原样写）。
 * buildXlsxSheets 可以生成多张工作表。
 */
export async function buildXlsxSheets(sheets) {
  const shared = [];
  const sIndex = (text) => { let i = shared.indexOf(text); if (i === -1) { shared.push(text); i = shared.length - 1; } return i; };
  const body = (rows) => rows.map((cells, r) => `<row r="${r + 1}">${cells.map((cell, c) => {
    const ref = `${col(c)}${r + 1}`;
    if (cell === null || cell === undefined || cell === '') return '';
    if (typeof cell === 'object' && 'n' in cell) return `<c r="${ref}"><v>${esc(cell.n)}</v></c>`;
    if (typeof cell === 'object' && 'e' in cell) return `<c r="${ref}" t="e"><v>${esc(cell.e)}</v></c>`;
    if (typeof cell === 'object') return `<c r="${ref}"${typeof cell.v === 'string' && !/^-?\d+(\.\d+)?$/.test(cell.v) ? ' t="str"' : ''}><f>${esc(cell.f)}</f><v>${esc(cell.v)}</v></c>`;
    if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
    return `<c r="${ref}" t="s"><v>${sIndex(cell)}</v></c>`;
  }).join('')}</row>`).join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  const tags = sheets.map((sh, i) => `<sheet name="${esc(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${tags}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`);
  // 先把各表的 XML 生成出来（body 会往 shared 里登记字符串），再写 sharedStrings，否则会是空的。
  const bodies = sheets.map((sh) => body(sh.rows));
  zip.file('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${shared.map((t) => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join('')}</sst>`);
  bodies.forEach((xml, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xml}</sheetData></worksheet>`));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function buildXlsx(rows, sheetName = 'Sheet1') {
  return buildXlsxSheets([{ name: sheetName, rows }]);
}

export async function buildDocx(paragraphs) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function createProject(app, headers = A) {
  const res = await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: '怀柔农耕研学', school: '阳光实验小学', theme: '农耕文化', activityDate: '2027年4月12日 至 2027年4月13日', location: '北京', audience: '五年级', headcount: 120 } });
  if (res.statusCode !== 201) throw new Error(`create project failed: ${res.statusCode} ${res.body}`);
  return res.json().project.projectId;
}

/** 建一个供应商 + 服务 + 报价，返回编号。 */
export async function seedSupplier(call, headers = A, { amount = '120', priceState, validUntil = '2099-12-31', name = '阳光农场', category = 'base' } = {}) {
  const sp = await call('POST', '/api/context/suppliers', { name, category, region: '北京市怀柔区', contact: { person: '王经理', phone: '13800000000', address: '怀柔区某路 1 号' } }, headers);
  if (sp.statusCode !== 201) throw new Error(`seed supplier: ${sp.statusCode} ${sp.body}`);
  const supplierId = sp.json().supplier.supplierId;
  const sv = await call('POST', `/api/context/suppliers/${supplierId}/services`, { name: '农耕体验课', billingUnit: 'per_person', capacity: 300, ageGroups: ['primary'] }, headers);
  const serviceId = sv.json().service.serviceId;
  const qt = await call('POST', `/api/context/services/${serviceId}/quotes`, { audience: 'student', season: 'any', ...(priceState ? { priceState } : {}), amount, priceSource: 'quote', validUntil }, headers);
  if (qt.statusCode !== 201) throw new Error(`seed quote: ${qt.statusCode} ${qt.body}`);
  return { supplierId, serviceId, quoteId: qt.json().quote.quoteId };
}
