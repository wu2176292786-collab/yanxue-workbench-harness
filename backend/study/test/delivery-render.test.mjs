/**
 * M1 渲染：9 类模板全部生成合法 docx；点名表为空白可打印表格且无个人信息；
 * 缺失字段以占位符出现；家长版文本不携带内部成本与供应商信息。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { seedDoc } from '../src/planning/model.ts';
import { applyPatch } from '../src/planning/service.ts';
import { assembleDelivery } from '../src/planning/delivery-fields.ts';
import { filterForRole } from '../src/planning/delivery-audience.ts';
import { DELIVERY_TEMPLATES, DELIVERY_TEMPLATE_BY_CODE } from '../src/planning/delivery-templates.ts';
import { renderDeliveryDocx, buildDeliveryPack, deliveryFileName } from '../src/planning/delivery-render.ts';

const docText = (xml) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');

const META = { projectName: '怀柔农耕研学', generatedAt: Date.UTC(2027, 3, 10, 4, 0, 0), dataRevision: 3 };

function seededDoc() {
  let doc = seedDoc({
    projectId: 'p', tenantId: 't', school: '阳光实验小学', theme: '农耕文化',
    activityDate: '2027-04-12 至 2027-04-13', location: '北京怀柔', audience: '五年级', headcount: 120,
  }, 1);
  return applyPatch(doc, {
    requirements: { teachers: 8, contact: '王老师', specialCare: '2 名学生花粉过敏' },
    resources: { upsert: [{ name: '东滩基地', category: 'base', provider: '阳光农场' }] },
    budget: { upsert: [{ category: 'base', name: '午餐', quantity: '120', unit: '人', unitPrice: '40' }] },
  }, 'user', 2).doc;
}

async function renderXml(template, doc) {
  const assembled = assembleDelivery(doc);
  const view = filterForRole(assembled, template.role);
  const buf = await renderDeliveryDocx(template, view, META);
  assert.ok(Buffer.isBuffer(buf) && buf.length > 200, `${template.code} 应渲染为非空 Buffer`);
  const zip = await JSZip.loadAsync(buf);
  return { xml: await zip.file('word/document.xml').async('string'), buf };
}

test('9 类模板全部渲染为可解包的 docx', async () => {
  const doc = seededDoc();
  for (const template of DELIVERY_TEMPLATES) {
    const { xml } = await renderXml(template, doc);
    assert.ok(xml.includes('宋体') && xml.includes('黑体'), `${template.code} 使用中文字体`);
  }
});

test('点名表：出发/到达/返程三段空白表格，表头齐全且不含学生个人信息', async () => {
  const rollcall = DELIVERY_TEMPLATE_BY_CODE.get('rollcall-sheet');
  const { xml } = await renderXml(rollcall, seedDoc({ projectId: 'p', tenantId: 't' }, 1));
  const text = docText(xml);
  for (const stage of ['出发点名', '到达点名', '返程点名']) assert.match(text, new RegExp(stage));
  for (const header of ['序号', '姓名', '班级', '签名', '备注']) assert.ok(xml.includes(header), `缺表头 ${header}`);
  assert.doesNotMatch(text, /花粉过敏|阳光农场|午餐/, '不出现个人照护或内部信息');
});

test('家长告知书：缺失字段出现占位符，且不携带供应商名、成本项与金额', async () => {
  const notice = DELIVERY_TEMPLATE_BY_CODE.get('parent-notice');
  const { xml } = await renderXml(notice, seededDoc());
  const text = docText(xml);
  assert.match(text, /【待补充：集合地点】|【待补充：机构名称】/, '缺失字段以占位符标注');
  assert.ok(!text.includes('阳光农场'), '家长版不出现供应商名称');
  assert.ok(!text.includes('午餐'), '家长版不出现成本项名称');
  assert.ok(!/40\.00/.test(text), '家长版不出现单价金额');
  assert.ok(!text.includes('花粉过敏'), '家长版不出现特殊照护信息');
});

test('教师流程表：保留行程安排与特殊照护提示', async () => {
  const routine = DELIVERY_TEMPLATE_BY_CODE.get('teacher-routine');
  const { xml } = await renderXml(routine, seededDoc());
  const text = docText(xml);
  assert.match(text, /带队老师流程表/);
  assert.ok(text.includes('花粉过敏'), '教师版可见特殊照护要求');
});

test('整包 ZIP：9 份 docx + 说明清单，文件名含项目名、模板版本、日期与文件类型', async () => {
  const doc = seededDoc();
  const { zip, entries, readme } = await buildDeliveryPack(doc, DELIVERY_TEMPLATES, META);
  const packed = await JSZip.loadAsync(zip);
  const names = Object.keys(packed.files);
  assert.equal(entries.length, 9);
  for (const entry of entries) {
    assert.ok(names.includes(entry.fileName));
    assert.match(entry.fileName, /怀柔农耕研学_.*_v1_20270410_Word\.docx/, '文件名含项目名/版本/日期/类型');
  }
  assert.ok(names.includes('00_说明.txt'));
  assert.match(readme, /交付文件包/);
  assert.match(readme, /不含内部成本、供应商名称/);
  const readmeText = await packed.file('00_说明.txt').async('string');
  assert.match(readmeText, /家长版材料不含内部成本/);
});

test('单份文件名与模板版本一致', () => {
  const notice = DELIVERY_TEMPLATE_BY_CODE.get('parent-notice');
  const name = deliveryFileName(notice, META);
  assert.match(name, /_v1_20270410_Word\.docx/);
});
