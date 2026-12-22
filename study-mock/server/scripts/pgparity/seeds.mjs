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

  return { seededSupplierId, seededServiceId, seededQuoteId };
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
