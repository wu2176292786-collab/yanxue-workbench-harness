process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';
/**
 * 策划工作台第二批：分模块方案正文、教学质量审查（G2）记录、Word / Excel / ZIP 导出。
 * JSONL 临时目录；不调用模型。导出文件解包后核对内容，确认没写的不补、过期的标出来。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-0123456789abcdef0123456789';
process.env.AUTH_REQUIRED = 'false';

import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-planning2-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { default: JSZip } = await import('jszip');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const A = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
const B = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };
const AGENT = { ...A, 'x-yx-actor': 'agent' };
const KEYS = Array.from({ length: 12 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`);

async function fresh(seedFile) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-planning2-app-'));
  const planningFile = join(dir, 'planning.jsonl');
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const mk = () => buildApp({ projectStore, planningStore: new JsonlPlanningStore(planningFile), storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(), drivers: { storage: 'local', authStore: 'memory' } });
  let app = mk();
  const created = await app.inject({ method: 'POST', url: '/api/projects', headers: A, payload: { name: '北京科技探索研学', school: '阳光实验小学', theme: '科技探索', activityDate: '2027-04-12 至 2027-04-14', location: '北京', audience: '五年级', headcount: 180 } });
  const id = created.json().project.projectId;
  if (seedFile) { await app.close(); seedFile(planningFile, id); app = mk(); }
  let rev = 0;
  const raw = (method, path, payload, headers = A) => app.inject({ method, url: `/api/projects/${id}/planning${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  const ok = async (method, path, body, headers = A) => {
    const res = await raw(method, path, { expectedRevision: rev, ...body }, headers);
    assert.equal(res.statusCode, 200, `${method} ${path}: ${res.body}`);
    rev = res.json().revision;
    return res.json();
  };
  return { app, id, raw, ok, rev: () => rev, setRev: (n) => { rev = n; } };
}

const BASE = {
  requirements: { teachers: 20, budgetPerHead: 150000, budgetBasis: 'students', contact: '王老师' },
  itinerary: { upsert: [{ day: 1, startAt: '09:00', endAt: '11:30', title: '科技馆探究课', objective: '理解能量转换' }] },
  budget: { upsert: [{ category: 'base', name: '基地及课程', quantity: '180', unit: '人', unitPrice: '320' }, { category: 'insurance', name: '保险', quantity: '200', unit: '人', unitPrice: '15' }, { category: 'transport', name: '大巴', quantity: '5', unit: '辆' }] },
};
/** 建项目时填的学生人数。 */
const HEADCOUNT = 180;
const allSections = (text = (k) => `${k} 的正文`) => Object.fromEntries(KEYS.map((k) => [k, text(k)]));

describe('分模块方案正文', () => {
  test('Agent 逐模块写入；快照按 12 模块顺序返回，没写的为空', async () => {
    const { app, ok } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      await ok('POST', '/ahead', { through: 'handbook' }); // 用户允许助手连续做，这组测试看的不是阶段闸门
      const snap = await ok('PATCH', '', { proposal: { sections: { m01: '背景正文', m06: { content: '| 时间 | 活动 |\n|---|---|\n| 09:00 | 探究课 |' } } } }, AGENT);
      assert.equal(snap.proposal.length, 12);
      assert.equal(snap.proposal[0].title, '一、课程背景');
      assert.equal(snap.proposal[0].section.source, 'agent');
      assert.equal(snap.proposal[1].section, null);
      assert.equal(snap.stages.find((s) => s.key === 'proposal').status, 'in_progress');
      assert.ok(snap.quality.issues.some((i) => /方案还缺 10 个模块/.test(i.message)));
      const bad = await app.inject({ method: 'PATCH', url: `/api/projects/${snap.projectId}/planning`, headers: A, payload: { expectedRevision: snap.revision, proposal: { sections: { m99: 'x' } } } });
      assert.equal(bad.statusCode, 400);
    } finally { await app.close(); }
  });

  test('用户改过的模块 Agent 不能直接覆盖；用户同意后可以', async () => {
    const { app, ok, raw, rev } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      await ok('POST', '/ahead', { through: 'handbook' }); // 用户允许助手连续做，这组测试看的不是阶段闸门
      await ok('PATCH', '', { proposal: { sections: { m03: 'Agent 初稿' } } }, AGENT);
      const edited = await ok('PATCH', '', { proposal: { sections: { m03: '我改过的主题表述' } } });
      assert.equal(edited.proposal[2].section.source, 'user');
      const blocked = await raw('PATCH', '', { expectedRevision: rev(), proposal: { sections: { m03: 'Agent 想重写', m04: '地点' } } }, AGENT);
      assert.equal(blocked.statusCode, 409);
      assert.equal(blocked.json().error, 'user_edited_section');
      const after = (await raw('GET', '')).json();
      assert.equal(after.proposal[2].section.content, '我改过的主题表述');
      assert.equal(after.proposal[3].section, null, '被拒绝的请求整体不落盘');
      // 带上旧的「用户同意」标记也没用：助手没有任何办法覆盖用户改过的模块。
      const forced = await raw('PATCH', '', { expectedRevision: rev(), overrideConfirmed: true, proposal: { sections: { m03: 'Agent 重写' } } }, AGENT);
      assert.equal(forced.json().error, 'user_edited_section');
      assert.match(forced.json().message, /没有任何参数能绕过/);
      // 用户自己改当然可以。
      assert.equal((await ok('PATCH', '', { proposal: { sections: { m03: '我又改了一次' } } })).proposal[2].section.content, '我又改了一次');
    } finally { await app.close(); }
  });

  test('精准过期：改人数只让正文里写了旧人数的模块过期；同一次请求里重写的模块不算', async () => {
    const { app, ok, raw, rev } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      await ok('POST', '/ahead', { through: 'handbook' }); // 用户允许助手连续做，这组测试看的不是阶段闸门
      // m09、m10 的叙述里写了当时的学生人数（HEADCOUNT），其余模块没提。
      await ok('PATCH', '', { proposal: { sections: allSections((k) => (k === 'm09' || k === 'm10' ? `${k} 的正文，按 ${HEADCOUNT} 名学生准备` : `${k} 的正文`)) } }, AGENT);
      const snap = await ok('PATCH', '', { requirements: { students: 200 }, proposal: { sections: { m02: '按 200 人重写的实施对象' } } });
      const stale = snap.proposal.filter((m) => m.section.stale).map((m) => m.key);
      assert.deepEqual(stale, ['m09', 'm10'], 'm02 这次一起重写了，m09 活动准备和 m10 安全依赖人数');
      assert.deepEqual(snap.impact.staleSections.map((m) => m.key), ['m09', 'm10']);
      assert.equal(snap.stages.find((s) => s.key === 'proposal').status, 'stale');
      assert.ok(snap.quality.issues.some((i) => i.severity === 'blocker' && /十、安全注意事项」已过期/.test(i.message)));
      // 用户核对后认为 m09 仍然适用：去掉过期标记，不算改方案；Agent 不能替用户做这个判断
      assert.equal((await raw('PATCH', '', { expectedRevision: rev(), proposal: { keep: ['m09'] } }, AGENT)).statusCode, 403);
      const kept = await ok('PATCH', '', { proposal: { keep: ['m09'] } });
      assert.deepEqual(kept.proposal.filter((m) => m.section.stale).map((m) => m.key), ['m10']);
      assert.deepEqual(kept.impact.changed, [], '保留不算修改方案正文');
      const fixed = await ok('PATCH', '', { proposal: { sections: { m10: '新的安全注意事项' } } });
      assert.ok(fixed.proposal.every((m) => !m.section.stale));
    } finally { await app.close(); }
  });

  test('方案正文改了，已登记的手册要核对；预算表不受影响', async () => {
    const { app, ok } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      await ok('PATCH', '', { proposal: { sections: allSections() } });
      for (const [type, title] of [['student_handbook', '学生手册'], ['budget_sheet', '预算表']]) await ok('POST', '/artifacts', { type, title });
      const snap = await ok('PATCH', '', { proposal: { sections: { m08: '课程内容大改' } } });
      assert.deepEqual(snap.impact.staleArtifacts.map((a) => a.title), ['学生手册']);
    } finally { await app.close(); }
  });

  test('旧版本存下来的文档没有方案字段也能正常读写', async () => {
    const legacy = (file, id) => writeFileSync(file, `${JSON.stringify({ kind: 'put', projectId: id, doc: {
      projectId: id, tenantId: 't_aaaaaaaaaaaaaaaa', revision: 3, createdAt: 1, updatedAt: 1, updatedBy: 'user',
      requirements: { teachers: { value: 20, source: 'user', sourceRef: null, status: 'confirmed', updatedAt: 1 } },
      itinerary: [], resources: [], budgetItems: [], artifacts: [], confirmations: {}, depRevisions: {}, events: [], eventSeq: 0, idempotency: [],
    } })}\n`);
    const { app, ok, raw, setRev } = await fresh(legacy);
    try {
      const snap = (await raw('GET', '')).json();
      assert.equal(snap.revision, 3);
      assert.equal(snap.proposal.length, 12);
      assert.equal(snap.review, null);
      setRev(3);
      const next = await ok('PATCH', '', { proposal: { sections: { m01: '背景' } } });
      assert.equal(next.proposal[0].section.content, '背景');
    } finally { await app.close(); }
  });
});

describe('回写项目资料（单向，只回写已确认的值）', () => {
  test('用户确认的值写回项目；Agent 填的待确认值不写回；确认后才写回', async () => {
    const { app, id, ok, raw, rev } = await fresh();
    const project = async () => (await app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: A })).json().project;
    try {
      // 用户改学生人数（用户改的直接算已确认）
      const first = await ok('PATCH', '', { requirements: { students: 200, teachers: 20 } });
      assert.deepEqual(first.projectSync, { updated: ['学生人数'], failed: false });
      assert.equal((await project()).headcount, 200);
      // Agent 填的是待确认的值 → 不回写；已确认的主题它改不了
      assert.equal((await raw('PATCH', '', { expectedRevision: rev(), requirements: { theme: '航天探索' } }, AGENT)).json().error, 'confirmed_field');
      const agent = await ok('PATCH', '', { requirements: { departure: '天津' } }, AGENT);
      assert.deepEqual(agent.projectSync?.updated ?? [], []);
      assert.equal((await project()).theme, '科技探索', '助手改不了已确认的主题，项目资料不变');
      // 用户自己改主题：回写
      const confirmed = await ok('PATCH', '', { requirements: { theme: '航天探索' } });
      assert.deepEqual(confirmed.projectSync.updated, ['课程主题']);
      assert.equal((await project()).theme, '航天探索');
      // 日期：起止合成一段文字；清空的值不抹掉项目资料
      const dates = await ok('PATCH', '', { requirements: { endDate: '2027-04-15', school: null } });
      assert.deepEqual(dates.projectSync.updated, ['活动日期']);
      const after = await project();
      assert.equal(after.activityDate, '2027-04-12 至 2027-04-15');
      assert.equal(after.school, '阳光实验小学', '清空策划里的学校不会清空项目资料');
      // 没有差异时不写
      const noop = await ok('PATCH', '', { requirements: { contact: '王老师' } });
      assert.deepEqual(noop.projectSync.updated, []);
      // 项目资料之后被别处改了，策划这边不会被反向覆盖
      await app.inject({ method: 'PATCH', url: `/api/projects/${id}`, headers: A, payload: { location: '上海' } });
      assert.equal((await app.inject({ method: 'GET', url: `/api/projects/${id}/planning`, headers: A })).json().requirements.destination.value, '北京');
    } finally { await app.close(); }
  });
});

describe('试运行与错误定位', () => {
  test('dryRun 只校验不保存', async () => {
    const { app, raw } = await fresh();
    try {
      const dry = (body, headers = AGENT) => raw('PATCH', '', { expectedRevision: 0, dryRun: true, ...body }, headers);
      let res = await dry({ requirements: { teachers: 24 } });
      assert.deepEqual(res.json(), { dryRun: true, wouldChange: true, revision: 0 });
      // 改已确认的值：带不带旧的同意标记都被拒绝
      assert.equal((await dry({ requirements: { students: 260 } })).statusCode, 409);
      assert.equal((await dry({ overrideConfirmed: true, requirements: { students: 260 } })).statusCode, 409);
      // 不合格的内容：试运行就报错，而且说清是第几条
      res = await dry({ requirements: { teachers: 24 }, itinerary: { upsert: [{ day: 1, startAt: '09:00', endAt: '10:00', title: '课' }, { day: 1, startAt: '10:00', endAt: '11:00' }] } });
      assert.equal(res.statusCode, 400);
      assert.match(res.json().message, /^第 2 条行程：行程名称不能为空/);
      assert.equal((await raw('GET', '')).json().revision, 0, '试运行什么都没保存');
    } finally { await app.close(); }
  });
});

describe('教学质量审查（G2）', () => {
  test('记录审查意见只是建议：不改变硬门槛，数据再变就标为过期', async () => {
    const { app, ok, raw, rev } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      const before = (await raw('GET', '')).json();
      assert.equal(before.quality.gates.G2.status, 'not_run');
      const hardPass = before.quality.hardPass;
      const reviewed = await ok('POST', '/review', { summary: '目标与活动基本对应，评价设计偏弱。', issues: [
        { dimension: '教育性', level: 'error', location: '十一、课程考核评价', problem: '只有结果性评价', fix: '补充过程性评价量表' },
        { dimension: '时间', level: 'suggestion', problem: '午休时间偏短' },
      ] }, AGENT);
      assert.equal(reviewed.quality.gates.G2.status, 'reviewed');
      assert.equal(reviewed.quality.gates.G2.errors, 1);
      assert.equal(reviewed.quality.gates.G2.suggestions, 1);
      assert.equal(reviewed.quality.hardPass, hardPass, '审查里的 error 不会变成系统阻断项，也不会让系统判通过');
      assert.equal(reviewed.review.by, 'agent');
      assert.ok(!reviewed.quality.issues.some((i) => /过程性评价/.test(i.message)));
      const changed = await ok('PATCH', '', { requirements: { theme: '航天探索' } });
      assert.equal(changed.review.stale, true);
      assert.equal(changed.impact.reviewStale, true);
      assert.equal(changed.quality.gates.G2.status, 'stale');
      // 校验
      assert.equal((await raw('POST', '/review', { expectedRevision: rev(), issues: [] })).statusCode, 400, '必须有总体意见');
      assert.equal((await raw('POST', '/review', { expectedRevision: rev(), summary: 'x', issues: [{ level: 'fatal', problem: 'x' }] })).statusCode, 400);
      assert.equal((await raw('POST', '/review/delete', { expectedRevision: rev() }, AGENT)).statusCode, 403);
      assert.equal((await ok('POST', '/review/delete', {})).review, null);
    } finally { await app.close(); }
  });

  test('依据旧版本做的审查，登记时就是过期', async () => {
    const { app, ok } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      await ok('PATCH', '', { requirements: { theme: '航天探索' } });
      const snap = await ok('POST', '/review', { summary: '按第 1 版审的', inputRevision: 1 }, AGENT);
      assert.equal(snap.review.stale, true);
    } finally { await app.close(); }
  });
});

describe('导出', () => {
  const unzipText = async (buffer, path) => (await JSZip.loadAsync(buffer)).file(path).async('string');
  const docText = (xml) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');

  test('方案 Word：封面写明草案和缺失模块，没写的不补，过期的标出来，表格保留', async () => {
    const { app, ok, raw } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      assert.equal((await raw('GET', '/export/proposal.docx')).statusCode, 409, '一个模块都没写时不给空文件');
      await ok('PATCH', '', { proposal: { sections: { m01: '背景**重点**内容', m02: `实施对象：共 ${HEADCOUNT} 名学生`, m06: '| 时间 | 活动 |\n|---|---|\n| 09:00 | 探究课 |' } } });
      await ok('PATCH', '', { requirements: { students: 200 } });
      const res = await raw('GET', '/export/proposal.docx');
      assert.equal(res.statusCode, 200);
      assert.match(res.headers['content-disposition'], /filename\*=UTF-8''.*\.docx/);
      const xml = await unzipText(res.rawPayload, 'word/document.xml');
      const text = docText(xml);
      assert.match(text, /北京科技探索研学/);
      assert.match(text, /草案 · 尚未定稿/);
      assert.match(text, /尚未撰写：三、课程主题/);
      assert.match(text, /已过期待核对：二、实施对象/);
      assert.match(text, /（本模块尚未撰写）/);
      assert.match(text, /【已过期】师生人数已修改/);
      assert.match(text, /学生 200 人，带队教师 20 人/);
      assert.ok(xml.includes('<w:tbl>'), '行程表导出为 Word 表格');
      assert.ok(xml.includes('宋体') && xml.includes('黑体'), '中文印刷字体');
      assert.ok(/<w:b\/>[^]*?重点/.test(xml), '行内加粗保留');
      assert.ok(!text.includes('**'));
      const md = await raw('GET', '/export/proposal.md');
      assert.match(md.body, /^# 北京科技探索研学 研学方案/);
      assert.match(md.body, /## 十二、附件：研学任务单\n\n（本模块尚未撰写）/);
    } finally { await app.close(); }
  });

  test('12 个模块齐全但未通过质检和交付确认，所有下载仍标草案且不影响下载', async () => {
    const { app, ok, raw } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      await ok('PATCH', '', { proposal: { sections: allSections((k) => `## 标题\n${k} 正文`) } });
      const text = docText(await unzipText((await raw('GET', '/export/proposal.docx')).rawPayload, 'word/document.xml'));
      assert.match(text, /草案 · 尚未定稿/);
      assert.match(text, /系统检查未通过/);
      for (const filename of ['proposal.docx', 'proposal.md', 'budget.xlsx', 'all.zip', 'budget.csv']) {
        const res = await raw('GET', filename === 'budget.csv' ? '/budget.csv' : `/export/${filename}`);
        assert.equal(res.statusCode, 200);
        assert.match(decodeURIComponent(res.headers['content-disposition']), /filename="[^"]*draft.*草案/);
        if (filename === 'proposal.md' || filename === 'budget.csv') assert.match(res.body, /草案/);
        if (filename === 'budget.xlsx') assert.match(await unzipText(res.rawPayload, 'xl/worksheets/sheet1.xml'), /草案/);
      }
      assert.ok(!text.includes('尚未撰写'));
    } finally { await app.close(); }
  });

  test('预算 Excel：金额是数字、未核算写文字不写 0、合计与系统一致', async () => {
    const { app, ok, raw } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      const res = await raw('GET', '/export/budget.xlsx');
      assert.equal(res.statusCode, 200);
      const zip = await JSZip.loadAsync(res.rawPayload);
      for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']) assert.ok(zip.file(part), part);
      const sheet = await zip.file('xl/worksheets/sheet1.xml').async('string');
      assert.match(sheet, /<c r="G5" s="2"><v>57600\.00<\/v><\/c>/, '小计是数字单元格');
      assert.match(sheet, /<c r="D5"><v>180<\/v><\/c>/, '数量不套金额格式');
      assert.match(sheet, /<c r="F7" t="inlineStr"><is><t[^>]*>未核算<\/t>/, '没有单价写「未核算」');
      assert.match(sheet, /已核算成本合计（不含未核算项）/);
      assert.match(sheet, /<v>60600\.00<\/v>/, '57600 + 3000');
      assert.match(sheet, /<v>270000\.00<\/v>/, '项目预算 1500 × 180');
      assert.ok(!sheet.includes('<v>0.00</v>'), '没有任何 0 元占位');
    } finally { await app.close(); }
  });

  test('ZIP：只打包真实存在的内容，说明文件如实写检查结果和没包含什么', async () => {
    const { app, ok, raw } = await fresh();
    try {
      assert.equal((await raw('GET', '/export/all.zip')).statusCode, 409, '什么都没有时不给空包');
      await ok('PATCH', '', BASE);
      await ok('PATCH', '', { proposal: { sections: { m01: '背景' } } });
      await ok('POST', '/artifacts', { type: 'student_handbook', title: '学生手册', url: '/plugins/dsh-study-manual/files/x.pdf' });
      const zip = await JSZip.loadAsync((await raw('GET', '/export/all.zip')).rawPayload);
      const names = Object.keys(zip.files).sort();
      assert.deepEqual(names.map((n) => n.slice(0, 2)), ['00', '01', '01', '02', '02']);
      assert.ok(names.slice(1).every(name => name.includes('草案')));
      const readme = await zip.file('00_说明.txt').async('string');
      assert.match(readme, /已写 1\/12 个模块/);
      assert.match(readme, /确定性检查未通过/);
      assert.match(readme, /教学质量审查：没有执行/);
      assert.match(readme, /学生手册（第 1 版）/);
      assert.match(readme, /PPT：目前没有接入/);
    } finally { await app.close(); }
  });

  test('导出同样受租户隔离保护', async () => {
    const { app, ok, raw } = await fresh();
    try {
      await ok('PATCH', '', BASE);
      for (const file of ['proposal.docx', 'proposal.md', 'budget.xlsx', 'all.zip']) assert.equal((await raw('GET', `/export/${file}`, undefined, B)).statusCode, 404, file);
      assert.equal((await raw('GET', '/export/unknown.bin')).statusCode, 404);
    } finally { await app.close(); }
  });
});
