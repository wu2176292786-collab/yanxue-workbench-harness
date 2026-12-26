/**
 * 事实由程序生成、叙述由人或模型写：方案和手册里的人数、行程表、预算表直接来自策划数据。
 * 这里直接调后端的函数，不起服务、不调模型。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedDoc } from '../src/planning/model.ts';
import { applyPatch } from '../src/planning/service.ts';
import { editHandbook, handbookView, CHAPTERS } from '../src/planning/handbook.ts';
import { factMismatches, proposalFacts, sectionFacts } from '../src/planning/facts.ts';
import { proposalMarkdown } from '../src/planning/export.ts';
import { runQuality } from '../src/planning/quality.ts';

const PROJECT = { projectId: 'p', tenantId: 't', school: '阳光实验小学', audience: '四年级', headcount: 120, activityDate: '2027-04-13 至 2027-04-13', location: '崇明东滩湿地公园', theme: '湿地观鸟' };
const KEYS = Array.from({ length: 12 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`);
/** 一份数据齐全的策划：需求、行程、资源、预算。用户身份写入，不受阶段闸门限制。 */
function planned(extra = {}) {
  let doc = seedDoc({ ...PROJECT, ...extra }, 1);
  doc = applyPatch(doc, {
    requirements: { teachers: 8, schoolStage: 'primary', contact: '王老师 13800000000', specialCare: '2 名学生花粉过敏' },
    itinerary: { upsert: [
      { day: 1, startAt: '08:20', endAt: '09:50', title: '乘车前往东滩', kind: 'transfer' },
      { day: 1, startAt: '10:00', endAt: '11:40', title: '湿地观鸟课', kind: 'course', location: '东滩湿地公园', objective: '识别三种水鸟' },
    ] },
    resources: { upsert: [{ name: '东滩湿地公园', category: 'base' }, { name: '学平险', category: 'insurance' }] },
    budget: { upsert: [{ category: 'base', name: '门票', quantity: '120', unit: '人', unitPrice: '40' }, { category: 'insurance', name: '学平险', quantity: '128', unit: '人', unitPrice: '5' }] },
  }, 'user', 2).doc;
  return doc;
}
const write = (doc, sections, actor = 'user', at = 3) => applyPatch(doc, { proposal: { sections } }, actor, at);
const all = (text = (k) => `${k} 的叙述`) => Object.fromEntries(KEYS.map((k) => [k, text(k)]));

test('事实块直接来自策划数据：实施对象、课程安排、活动准备、安全', () => {
  const doc = planned();
  assert.match(proposalFacts(doc, 'm02'), /\| 学生人数 \| 120 人 \|\n\| 带队教师 \| 8 人 \|\n\| 师生比 \| 1:15 \|/);
  assert.match(proposalFacts(doc, 'm02'), /\| 学段 \| 小学 \|/);
  const schedule = proposalFacts(doc, 'm06');
  assert.match(schedule, /\| 活动日期 \| 2027年4月13日 \|\n\| 活动天数 \| 1 天 \|/);
  assert.match(schedule, /\| 08:20–09:50 \| 乘车前往东滩 \| 交通 \|  \|\n\| 10:00–11:40 \| 湿地观鸟课 \| 课程 \| 东滩湿地公园 \|/);
  const prep = proposalFacts(doc, 'm09');
  assert.match(prep, /\| 研学基地 \| 1 \| 4,800 元 \|/);
  assert.match(prep, /\| 合计 \| 2 \| 5,440 元 \|\n\n每名学生分摊：45\.33 元/);
  assert.match(proposalFacts(doc, 'm10'), /\| 应急联系人 \| 王老师 13800000000 \|\n\| 特殊照护要求 \| 2 名学生花粉过敏 \|\n\| 保险 \| 已列入资源或预算 \|/);
  for (const key of ['m01', 'm05', 'm07', 'm08', 'm11', 'm12']) assert.equal(proposalFacts(doc, key), null, key);
});

test('数据不全时如实写待确认或未核算，不补一个看起来合理的值', () => {
  let doc = seedDoc({ projectId: 'p', tenantId: 't', school: '阳光实验小学' }, 1);
  assert.match(proposalFacts(doc, 'm02'), /\| 学生人数 \| 待确认 \|\n\| 带队教师 \| 待确认 \|\n\| 师生比 \| 待确认 \|/);
  assert.match(proposalFacts(doc, 'm06'), /（课程规划里还没有行程）/);
  doc = applyPatch(doc, { budget: { upsert: [{ category: 'base', name: '门票', quantity: '120', unit: '人' }] } }, 'user', 2).doc;
  assert.match(proposalFacts(doc, 'm09'), /\| 合计 \| 1 \| 0 元（有 1 项未核算，不是完整成本） \|/);
  assert.doesNotMatch(proposalFacts(doc, 'm09'), /每名学生分摊/);
});

test('导出的方案：事实块在前、叙述在后；改造前写的模块原样保留，不叠加事实块', async () => {
  const { doc } = write(planned(), { m06: '上午集中观察，下午整理记录。' });
  assert.equal(doc.proposal.m06.programFacts, true);
  const md = proposalMarkdown(doc, { projectName: '湿地观鸟研学', generatedAt: 0 });
  assert.match(md, /## 六、课程安排\n\n\| 项目 \| 内容 \|[\s\S]*\| 10:00–11:40 \| 湿地观鸟课 \| 课程 \| 东滩湿地公园 \|\n\n上午集中观察，下午整理记录。/);
  // 改造前写的模块：没有标记，正文里已经有模型抄的表。
  const legacy = structuredClone(doc);
  legacy.proposal.m06 = { content: '| 时间 | 活动 |\n|---|---|\n| 09:00 | 探究课 |', source: 'agent', updatedAt: 1, revision: 1, stale: false, staleReason: null };
  assert.equal(sectionFacts(legacy, 'm06'), null);
  const old = proposalMarkdown(legacy, { projectName: '湿地观鸟研学', generatedAt: 0 });
  assert.match(old, /## 六、课程安排\n\n\| 时间 \| 活动 \|/);
  assert.doesNotMatch(old, /湿地观鸟课/);
  // 用户接着改旧模块：仍按旧方式；助手重写：改用新方式。
  assert.equal(write(legacy, { m06: '用户改了一句' }).doc.proposal.m06.programFacts, undefined);
  legacy.ahead = { through: 'handbook', grantedAt: 1 };
  const { propose, decide } = await import('../src/planning/suggestions.ts');
  const pending = await propose(legacy, { suggestions: [
    { kind: 'proposal', key: 'm06', content: '助手重写的衔接', sourceRef: '任务说明', excerpt: '整章重写' },
  ] }, 'agent', 10);
  const adopted = decide(pending.doc, pending.doc.suggestions[0].suggestionId, 'accept', 11).doc;
  assert.equal(adopted.proposal.m06.source, 'user');
  assert.match(proposalMarkdown(adopted, { projectName: '研学', generatedAt: 0 }), /湿地观鸟课[\s\S]*助手重写的衔接/);
  assert.equal(write(legacy, { m06: '助手重写的叙述' }, 'agent').doc.proposal.m06.programFacts, true);
});

test('改了人数：事实块跟着变，没提旧人数的叙述不过期；提了的才过期；阶段确认照样要重新确认', () => {
  let { doc } = write(planned(), all((k) => (k === 'm10' ? '全体 120 名同学分 6 组，每组 20 名学生。' : `${k} 的叙述`)));
  doc.confirmations.proposal = { confirmedAt: 4, revision: doc.revision, stale: false, staleReason: null };
  const changed = applyPatch(doc, { requirements: { students: 110 } }, 'user', 5);
  doc = changed.doc;
  assert.match(sectionFacts(doc, 'm02'), /\| 学生人数 \| 110 人 \|/);
  assert.deepEqual(changed.impact.staleSections.map((m) => m.key), ['m10']);
  assert.deepEqual(changed.impact.refreshedSections.map((m) => m.key), ['m02', 'm09']);
  assert.equal(doc.proposal.m02.stale, false);
  assert.equal(doc.confirmations.proposal.stale, true, '数据变了，方案阶段要用户重新确认');
  // 改的是 12→… 这种短数字时，正文里的「120」不算提到。
  const teachers = applyPatch(write(planned(), all(() => '全体 120 名同学。')).doc, { requirements: { teachers: 9 } }, 'user', 5);
  assert.deepEqual(teachers.impact.staleSections, []);
});

test('主题、行程这类改动，叙述照旧过期：它们一变，写的内容本身就该重看', () => {
  const { doc } = write(planned(), all());
  assert.deepEqual(applyPatch(doc, { requirements: { theme: '自然笔记' } }, 'user', 5).impact.staleSections.map((m) => m.key), ['m01', 'm03', 'm05', 'm07', 'm08']);
  const moved = applyPatch(doc, { itinerary: { upsert: [{ day: 1, startAt: '13:00', endAt: '14:00', title: '自然笔记', kind: 'course' }] } }, 'user', 5);
  assert.ok(moved.impact.staleSections.some((m) => m.key === 'm06'));
  assert.match(sectionFacts(moved.doc, 'm06'), /\| 13:00–14:00 \| 自然笔记 \| 课程 \|/);
});

test('正文里的人数、天数和策划数据对不上会被指出来；说分组、说下限的不算', () => {
  const doc = planned();
  assert.deepEqual(factMismatches(doc, '本次共 115 名学生参加，带队教师 6 人，为期 2 天。'),
    ['写的是「115 名学生」，策划数据里学生人数是 120', '写的是「带队教师 6 人」，策划数据里带队教师是 8 人', '写的是「为期 2 天」，策划数据里活动是 1 天']);
  assert.deepEqual(factMismatches(doc, '全体 120 名同学分 6 组，每组 20 名学生，每车至少 2 名带队教师，共 1 天。'), []);
  assert.deepEqual(factMismatches(doc, '学生人数：130人'), ['写的是「学生人数：130人」，策划数据里学生人数是 120']);
  const { doc: written } = write(doc, { m02: '本次共 115 名学生参加。' });
  const issue = runQuality(written, '2027-01-01').issues.find((i) => i.ref === 'm02');
  assert.deepEqual([issue.severity, issue.stage], ['warning', 'proposal']);
  assert.match(issue.message, /方案「二、实施对象」正文写的是「115 名学生」，策划数据里学生人数是 120，请核对/);
});

test('手册：事实一行一条；出文件时拼在正文前面；学生版不带联系人和内部信息；旧章节不叠加', () => {
  let doc = planned();
  for (const audience of ['student', 'teacher']) {
    doc = editHandbook(doc, audience, { chapters: Object.fromEntries(CHAPTERS[audience].map((k) => [k, `现场学习 ${k}`])) }, 'user', 6).doc;
  }
  const student = handbookView(doc, 'student');
  assert.equal(student.chapterFacts.intro, '学校：阳光实验小学\n年级：四年级\n课程主题：湿地观鸟\n活动日期：2027年4月13日\n目的地：崇明东滩湿地公园');
  assert.equal(student.chapterFacts.schedule, '08:20–09:50 乘车前往东滩\n10:00–11:40 湿地观鸟课（东滩湿地公园）');
  assert.equal(student.chapters.schedule.content, '现场学习 schedule', '编辑时看到的还是自己写的叙述');
  assert.ok(!JSON.stringify(student.chapterFacts).includes('王老师'));
  const rendered = handbookView(doc, 'student', true);
  assert.equal(rendered.chapters.schedule.content, '08:20–09:50 乘车前往东滩\n10:00–11:40 湿地观鸟课（东滩湿地公园）\n现场学习 schedule');
  assert.equal(rendered.chapters.tasks.content, '现场学习 tasks');
  const teacher = handbookView(doc, 'teacher', true);
  assert.match(teacher.chapters.staffing.content, /^学生人数：120 人\n带队教师：8 人\n师生比：1:15\n项目联系人：王老师 13800000000\n现场学习 staffing$/);
  assert.match(teacher.chapters.emergency.content, /^应急联系人：王老师 13800000000\n特殊照护要求：2 名学生花粉过敏\n保险：已列入资源或预算\n/);
  // 改造前写的章节没有标记：不叠加。
  delete doc.handbooks.student.chapters.schedule.programFacts;
  assert.equal(handbookView(doc, 'student', true).chapters.schedule.content, '现场学习 schedule');
  assert.equal(handbookView(doc, 'student').chapterFacts.schedule, undefined);
});

test('手册：改了人数，没提旧人数的章节不过期，出文件时用的是新数据；改主题照旧全部过期', () => {
  let doc = planned();
  doc = editHandbook(doc, 'teacher', { chapters: Object.fromEntries(CHAPTERS.teacher.map((k) => [k, k === 'rollcall' ? '全体 120 名学生按班点名' : `带队要点 ${k}`])) }, 'user', 6).doc;
  const changed = applyPatch(doc, { requirements: { students: 110 } }, 'user', 7).doc;
  const stale = Object.entries(changed.handbooks.teacher.chapters).filter(([, c]) => c.stale).map(([k]) => k);
  assert.deepEqual(stale, ['rollcall']);
  assert.match(handbookView(changed, 'teacher').chapterFacts.staffing, /学生人数：110 人/);
  const themed = applyPatch(doc, { requirements: { theme: '自然笔记' } }, 'user', 7).doc;
  assert.ok(Object.values(themed.handbooks.teacher.chapters).every((c) => c.stale));
});

test('新增的确定性规则：师生比、周一闭馆、天数和住宿、换地点没留路上的时间', () => {
  const messages = (doc) => runQuality(doc, '2027-01-01').issues.map((i) => `${i.gate} ${i.severity} ${i.message}`);
  // 师生比：小学 1:15，120 人 8 位老师刚好；7 位就超了。
  assert.ok(!messages(planned()).some((m) => /师生比/.test(m)));
  const few = applyPatch(planned(), { requirements: { teachers: 7 } }, 'user', 5).doc;
  assert.ok(messages(few).includes('G3 blocker 120 名学生只有 7 名带队教师，师生比 1:17.1，超过小学 1:15 的标准；至少需要 8 名带队教师'));
  // 不是小学按 1:20。
  const junior = applyPatch(planned({ audience: '初二' }), { requirements: { teachers: 6, schoolStage: 'junior' } }, 'user', 5).doc;
  assert.ok(!messages(junior).some((m) => /师生比/.test(m)));
  assert.ok(messages(applyPatch(junior, { requirements: { teachers: 5 } }, 'user', 6).doc).some((m) => /超过中学 1:20 的标准；至少需要 6 名/.test(m)));
  // 2027-04-12 是星期一。
  const monday = applyPatch(planned({ activityDate: '2027-04-12 至 2027-04-12' }), { itinerary: { upsert: [{ day: 1, startAt: '13:00', endAt: '15:00', title: '参观', kind: 'course', location: '上海自然博物馆', objective: '观察标本' }] } }, 'user', 5).doc;
  assert.ok(messages(monday).includes('G1 warning 第 1 天（4 月 12 日）是星期一，多数博物馆周一闭馆，请确认「参观」当天能进'));
  assert.ok(!messages(planned()).some((m) => /闭馆/.test(m)), '周二不提醒');
  // 一天的活动却有住宿；多天的活动没有住宿。
  const hotel = applyPatch(planned(), { budget: { upsert: [{ category: 'lodging', name: '酒店', quantity: '60', unit: '间', unitPrice: '300' }] } }, 'user', 5).doc;
  assert.ok(messages(hotel).includes('G1 warning 活动只有 1 天，但资源或预算里有住宿，请核对是不是当日往返'));
  assert.ok(messages(planned({ activityDate: '2027-04-13 至 2027-04-14' })).includes('G1 warning 活动共 2 天，资源和预算里都没有住宿'));
  // 两个环节地点不同、首尾相接。
  const jump = applyPatch(planned(), { itinerary: { upsert: [{ day: 1, startAt: '11:40', endAt: '12:30', title: '午餐', kind: 'meal', location: '园区外餐厅' }] } }, 'user', 5).doc;
  assert.ok(messages(jump).some(m => /G1 blocker .*湿地观鸟课.*午餐.*转场.*可用 0 分钟.*待核实/.test(m)));
});

test('助手在课程安排里再抄一张行程表会被拒绝；写叙述、用户自己写表格不受影响', () => {
  const doc = planned();
  doc.ahead = { through: 'handbook', grantedAt: 1 };
  const copied = '| 时间 | 环节 |\n|---|---|\n| 08:20–09:50 | 乘车 |\n| 10:00–11:40 | 观鸟 |';
  assert.throws(() => write(doc, { m06: copied }, 'agent'), { status: 400, message: /行程表由程序按策划数据生成.*正文里不要再画一张/ });
  assert.equal(write(doc, { m06: '08:20 出发前先点名；上午集中观察，10:00 开始分组。' }, 'agent').doc.proposal.m06.stale, false);
  assert.equal(write(doc, { m06: copied }).doc.proposal.m06.content, copied);
});

test('师生配比认年级和学段，年级不明采用更严格的标准并提示核对', () => {
  const check = (audience, schoolStage = null, teachers = 6) => {
    const doc = applyPatch(planned({ audience }), { requirements: { teachers, schoolStage } }, 'user', 5).doc;
    return runQuality(doc, '2027-01-01').issues.filter(i => i.gate === 'G3' && /师生比/.test(i.message));
  };
  for (const grade of ['四年级', '一年级', '六年级学生', '小学四年级', '4 年级', '６年级', '一至六年级', '小四', '1–6 年级', '四年级至初一', '4–8年级']) {
    const [issue] = check(grade);
    assert.equal(issue?.severity, 'blocker', grade);
    assert.match(issue.message, /小学 1:15.*至少需要 8 名/, grade);
  }
  for (const grade of ['初一', '初中一年级', '七年级', '高三', '十一年级', '12年级']) assert.deepEqual(check(grade), [], grade);
  assert.deepEqual(check('四年级', null, 8), []);
  assert.deepEqual(check('实验班', 'junior'), []);
  assert.equal(check('实验班')[0]?.severity, 'blocker');
  assert.equal(check('实验班', null, 8)[0]?.severity, 'warning');
  assert.match(check('实验班')[0].message, /学段.*1:15/);
});

test('人数和天数用中文书写时，变更和质检按完整数值识别，不误报分组或嵌套的小数位', () => {
  const doc = planned();
  const body = '全体一百二十名同学分组活动。';
  const draft = write(doc, { m02: '二百一十名学生', m10: body }).doc;
  const changed = applyPatch(draft, { requirements: { students: 110 } }, 'user', 5);
  assert.deepEqual(changed.impact.staleSections.map(m => m.key), ['m10']);
  assert.match(factMismatches(changed.doc, body)[0], /一百二十名同学.*110/);
  assert.deepEqual(factMismatches(doc, '全体一百二十名学生，带队教师八位，每组两名带队教师，至少六十名学生，共一天。'), []);
  for (const text of ['学生人数为一百零二人', '两百名学生', '全体三百位学员', '学生共一百一十人', '１８０名同学', '六位带队教师', '带队老师十人', '为期两天']) {
    assert.equal(factMismatches(doc, text).length, 1, text);
  }
  const teacher = editHandbook(doc, 'teacher', { chapters: { staffing: '八位带队教师', rollcall: '八点开始点名。' } }, 'user', 6).doc;
  const book = applyPatch(teacher, { requirements: { teachers: 10 } }, 'user', 7).doc.handbooks.teacher;
  assert.equal(book.chapters.staffing.stale, true);
  assert.equal(book.chapters.rollcall.stale, false);
  for (const description of ['四月十三日早上集合', '活动为期一天', '活动总计１天']) {
    const dated = write(doc, { m06: description }).doc;
    const moved = applyPatch(dated, { requirements: { endDate: '2027-04-14' } }, 'user', 8);
    assert.deepEqual(moved.impact.staleSections.map(m => m.key), ['m06'], description);
  }
});

test('起止日期部分缺失时，方案与手册说明缺少哪一天，不把开始日期写成单日行程', () => {
  const doc = planned({ activityDate: '2027-04-13' });
  const startOnly = '2027年4月13日开始，结束日期待确认';
  assert.ok(proposalFacts(doc, 'm06').includes(startOnly));
  assert.ok(handbookView(doc, 'student').chapterFacts.intro.includes(startOnly));
  assert.ok(handbookView(doc, 'teacher').chapterFacts.schedule.includes(startOnly));
  assert.ok(runQuality(doc, '2027-01-01').issues.some(i => i.severity === 'blocker' && /结束日期/.test(i.message)));
  const endOnly = applyPatch(doc, { requirements: { startDate: null, endDate: '2027-04-14' } }, 'user', 5).doc;
  assert.match(proposalFacts(endOnly, 'm06'), /开始日期待确认，2027年4月14日结束/);
  assert.match(proposalFacts(planned({ activityDate: '2027-04-13 至 2027-04-15' }), 'm06'), /2027年4月13日至2027年4月15日/);
});

test('学生手册文字、事实行和旧版渲染都核对没有货币符号的金额，保留教学数量', () => {
  const doc = planned();
  for (const text of ['门票成本4800', '本次活动费用4800', '总价4800', '团费4800人民币', '金额约为４，８００.００', '人均 45.33', '每人分摊四十五', '餐费合计：八百', '门票 4,800', '门票40.0', '门票 4,800.00', '门票成本4800元']) {
    assert.throws(() => editHandbook(doc, 'student', { chapters: { intro: text } }, 'user', 2), { code: 'handbook_private' }, text);
  }
  const good = '人均两张记录纸，人均1.5升水，讨论活动费用，集合时间为 8:00，步行 4800 米，120 名学生入场。';
  const book = editHandbook(doc, 'student', { chapters: Object.fromEntries(CHAPTERS.student.map(k => [k, good])) }, 'user', 2).doc;
  assert.equal(handbookView(book, 'student', true).chapters.tasks.content, good);
  book.handbooks.student.chapters.tasks.content = '活动费用4800';
  assert.equal(handbookView(book, 'student').chapters.tasks.content, '');
  assert.throws(() => handbookView(book, 'student', true), { code: 'handbook_private' });
  doc.requirements.theme.value = '门票成本4800';
  assert.doesNotMatch(handbookView(doc, 'student').chapterFacts.intro, /4800/);
  assert.match(editHandbook(doc, 'teacher', { chapters: { staffing: '本次活动费用4800' } }, 'user', 3).doc.handbooks.teacher.chapters.staffing.content, /4800/);
});
