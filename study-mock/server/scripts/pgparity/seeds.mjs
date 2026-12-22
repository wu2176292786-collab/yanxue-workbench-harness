/**
 * API 补种（工作包 2-1）：在内存后端上经真实写路径补有效形状。
 *
 * 为什么需要：批次一的导入 fixture 是回放形态（面向导入器验收）——部分字段
 * 形状不满足活读 API 的要求（planning/context 的视图组装需要完整结构）。
 * 补种走真实写路径（浏览器证明=用户 actor），写入发生在快照拷贝之前——
 * 两侧吃同一份拷贝，内容天然一致；生成的随机 id 由本模块捕获、交还探针
 * 做动态解析（探针路径里的 {seededXxx} 占位符）。
 *
 * 注意：seed 写响应本身不做对拍（服务端时间戳天然不同）——对拍的是
 * 「写后重读」的存储语义。
 */
import { apiAsUser } from './harness.mjs';

function must(res, what) {
  if (res.status >= 400) {
    throw new Error(`seed 失败 ${what}: ${res.status} ${(res.text ?? '').slice(0, 300)}`);
  }
  return res.json;
}

/**
 * 执行补种。port 是内存后端端口；jwtAlpha 是 t_alpha 租户 JWT。
 * 返回 { seededSupplierId, seededServiceId, seededQuoteId } 供探针占位符解析。
 */
export async function seedApiWrites({ port, jwtAlpha }) {
  const asUser = (method, path, body) => apiAsUser(port, method, path, { jwt: jwtAlpha, body });

  // ── context：供应商 → 服务 → 报价（有效形状，含电话/地址/资质/商事/注册信息）──
  const supplier = must(await asUser('POST', '/api/context/suppliers', {
    name: '补种运输公司',
    category: 'transport',
    region: '北京',
    contact: { person: '王调度', phone: '01012345678', address: '北京市朝阳区补种路 1 号' },
    serviceRegions: '京津冀',
    qualifications: [{ name: '道路运输经营许可证', validUntil: '2027-12-31', verified: 'verified' }],
    commercial: { payment: '月结', prepay: '无', cancellation: '提前 48 小时免费取消' },
  }), 'create supplier');
  const seededSupplierId = supplier.supplier.supplierId;

  const service = must(await asUser('POST', `/api/context/suppliers/${seededSupplierId}/services`, {
    name: '45 座大巴日租',
    billingUnit: 'per_vehicle_day',
    capacity: 45,
    capacityNote: '含司机',
  }), 'create service');
  const seededServiceId = service.service.serviceId;

  const quote = must(await asUser('POST', `/api/context/services/${seededServiceId}/quotes`, {
    audience: 'student',
    season: 'peak',
    priceState: 'priced',
    amount: '1800',
    priceSource: 'quote',
    inquiredAt: '2026-12-01',
    validUntil: '2027-03-31',
    note: '含高速费',
  }), 'create quote');
  const seededQuoteId = quote.quote.quoteId;

  // ── planning：给 unicode 项目 PATCH 有效策划内容（requirements + budget）──
  // GET 不带 body——proof 的 digest 为空字节 sha256。先取 revision。
  const getRes = await getAsUser(port, '/api/projects/p_par_unicode/planning', jwtAlpha);
  if (getRes.status !== 200) {
    throw new Error(`seed 失败 planning GET: ${getRes.status} ${(getRes.text ?? '').slice(0, 300)}`);
  }
  const rev = getRes.json?.revision ?? 0;
  const patch = must(await asUser('PATCH', '/api/projects/p_par_unicode/planning', {
    expectedRevision: rev,
    requirements: {
      school: '补种小学',
      students: 96,
      teachers: 6,
      startDate: '2027-04-12',
      endDate: '2027-04-13',
      destination: '北京科技馆',
      theme: '科学探索',
      schoolStage: 'primary',
      grade: '五年级',
      budgetPerHead: 350,
      budgetBasis: 'students',
    },
    budget: {
      upsert: [
        { category: 'base', name: '基地门票', quantity: 96, unit: '人次', unitPrice: 88 },
        { category: 'transport', name: '大巴', quantity: 2, unit: '车天', unitPrice: '1800.50' },
        { category: 'materials', name: '物料包', quantity: 96, unit: '份', unitPrice: null },
      ],
    },
  }), 'patch planning');
  void patch;

  // ── planning：写方案模块正文（m01/m03/m06）——导出探针的 200 前提。
  // user actor（带浏览器证明）不受阶段闸门限制；导出的 stage_blocked 只检查
  // 有没有模块正文，不要求阶段确认。内容确定性、无表格（m06 行程表由程序生成，
  // 正文抄表会被 duplicate_facts 拒——即使是 user 写，agent 限制在 user 不存在，
  // 但程序事实块机制要求正文不重复）。programFacts 标记让事实块由程序现算。
  const planGet2 = await getAsUser(port, '/api/projects/p_par_unicode/planning', jwtAlpha);
  const rev2 = planGet2.json?.revision ?? 0;
  must(await asUser('PATCH', '/api/projects/p_par_unicode/planning', {
    expectedRevision: rev2,
    proposal: {
      sections: {
        m01: '本次研学面向补种小学五年级学生。科学教育不是课堂的附属，而是孩子认识世界的另一双眼睛。北京科技馆的展品体系完整覆盖物质科学、生命科学、地球与宇宙三大领域，与五年级科学课标直接对应。',
        m03: '课程主题：科学探索——从观察到求证。围绕「提出问题—动手实验—记录证据—得出结论」四步，设计一天的探究动线。',
        m06: '课程安排按「入馆定向—展区探究—午间分享—深度实验—离馆总结」五个环节组织。各环节之间的衔接由带队教师按小组清点人数后口头交接，保证 96 名学生始终处于教师视线内。',
      },
    },
  }), 'patch planning proposal sections');

  // ── context references：给 tenant 作用域种可索引、可排序、可分页的真实参考文档。
  // multipart 上传 .txt（UTF-8 纯文本可走索引链）；标题里嵌入确定性词供检索。
  // 注意：updatedAt 是 seed 时刻墙钟，两侧吃同一份快照拷贝，排序证据一致。
  const refDocs = [
    { title: '科技馆研学方案参考甲', body: '研学实践活动方案参考。\n\n科技馆参观的组织要点：分组不超过十五人，每组配一名带队教师。\n\n安全预案包括集合点、紧急联系人与疏散路线三部分。' },
    { title: '科技馆研学课程设计参考乙', body: '课程设计参考文档。\n\n探究式学习的四个环节：提出问题、动手实验、记录证据、得出结论。\n\n每个环节教师只做引导，不代替学生操作。' },
    { title: '大巴运输合同范本参考丙', body: '运输服务合同参考。\n\n车辆要求：45 座以上旅游大巴，车况五年以内，司机持 A1 驾照满五年。\n\n保险要求：每座保额不低于五十万元。' },
  ];
  const seededReferenceIds = [];
  for (const rd of refDocs) {
    const boundary = 'parityboundary' + rd.title.length;
    const textBody = rd.body;
    const payload = [
      `--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\n${rd.title}`,
      `--${boundary}\r\nContent-Disposition: form-data; name="docType"\r\n\r\nproposal`,
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${encodeURIComponent(rd.title)}.txt"\r\nContent-Type: text/plain\r\n\r\n${textBody}`,
      `--${boundary}--\r\n`,
    ].join('\r\n');
    const res = await apiAsUser(port, 'POST', '/api/context/references', {
      jwt: jwtAlpha,
      rawBody: payload,
      contentType: `multipart/form-data; boundary=${boundary}`,
    });
    const created = must(res, `upload reference ${rd.title}`);
    seededReferenceIds.push(created.document.documentId);
  }

  // ── visual：给 unicode 项目写视觉规范 ──
  try {
    const visGet = await getAsUser(port, '/api/projects/p_par_unicode/visual', jwtAlpha);
    const visRev = visGet.json?.revision ?? visGet.json?.spec?.revision ?? 0;
    must(await asUser('PUT', '/api/projects/p_par_unicode/visual/spec', {
      expectedRevision: visRev,
      primaryColor: '#336699',
      secondaryColor: '#ffffff',
      accentColor: '#ff9900',
      illustrationStyle: '扁平插画',
      coreElements: ['齿轮', '烧杯', '放大镜'],
      titleStyle: '黑体',
      forbiddenElements: [],
    }), 'put visual spec');
  } catch (err) {
    // 视觉规范的 PUT 形状若与实际契约不符，让 seed 失败信息带着它——不写兜底。
    throw new Error(`seed visual 失败：${err.message}`);
  }

  return { seededSupplierId, seededServiceId, seededQuoteId, seededReferenceIds, seededReferenceId0: seededReferenceIds[0] };
}

/** GET + 浏览器证明（digest 为空字节 sha256）。 */
async function getAsUser(port, path, jwt) {
  const { mintBrowserProof } = await import('./mint.mjs');
  const proof = mintBrowserProof({
    tenant: 't_alpha', inst: 'inst_pgparity_test',
    method: 'GET', path, type: '',
    bodyBytes: '',
  });
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { authorization: `Bearer ${jwt}`, 'x-yx-browser-proof': proof },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, json, text };
}

/** 把探针路径里的 {seededXxx} 占位符替换为 seed 结果。 */
export function resolveDynamicPath(path, seedResult) {
  let out = path;
  for (const [key, value] of Object.entries(seedResult)) {
    out = out.split(`{${key}}`).join(value);
  }
  return out;
}
