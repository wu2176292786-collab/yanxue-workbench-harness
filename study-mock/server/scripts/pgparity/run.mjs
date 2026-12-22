#!/usr/bin/env node
/**
 * 对拍执行器（工作包 2-1）：boot 两侧后端 → 逐探针对拍 → 报告。
 *
 * 用法：
 *   node scripts/pgparity/run.mjs --database-url postgres://… [--work-dir /tmp/x]
 *     [--keep] [--tamper-case money|row-delete|field-change] [--json]
 *
 * 模式：
 *   普通模式        —— 基线对拍。全部探针一致则 PASS（exit 0）。
 *   --tamper-case X —— 阴性对照：导入完成后、PG 后端 boot 前，直接 SQL 篡改
 *                     数据库对应实体。探针必须 FAIL 且定位到被篡改的实体；
 *                     篡改后仍然 PASS 是对拍工具的失败（exit 3）。
 *
 * 报告：每条探针一致/不一致 + 差异定位（路径+kind+类型元数据，不含业务原文）。
 * 探针失败列表写入 <work-dir>/report.json（--json 时同时打到 stdout）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupParity } from './harness.mjs';
import { seedApiWrites, resolveDynamicPath } from './seeds.mjs';
import { PROBES, resolveIdentity } from './probes.mjs';
// 比较模块可替换（PGPARITY_COMPARE_MODULE）——mutation 验证用：
// 变异副本替换断言逻辑后，同一 harness 必须表现出可预期的检测能力变化。
const compareModulePath = process.env.PGPARITY_COMPARE_MODULE ?? './compare.mjs';
const { compareJson, compareBinary, compareZipExport, compareText } = await import(
  compareModulePath.startsWith('/') ? `file://${compareModulePath}` : compareModulePath
);

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg.startsWith('--')) {
    const name = arg.slice(2);
    if (['keep', 'json'].includes(name)) args[name] = true;
    else args[name] = process.argv[++i];
  }
}

const databaseUrl = args['database-url'] ?? process.env.PGPARITY_DATABASE_URL;
if (!databaseUrl) {
  console.error('缺 --database-url（或 PGPARITY_DATABASE_URL）');
  process.exit(2);
}
const workDir = args['work-dir'] ?? `/tmp/pgparity-${Date.now()}`;
mkdirSync(workDir, { recursive: true });

const log = (msg) => console.error(`[pgparity] ${msg}`);

/** 阴性对照篡改定义：SQL + 预期命中的探针 id/路径片段。 */
const TAMPERS = {
  money: {
    description: '把 p_par_unicode 策划文档「大巴」预算行单价 180050 分改成 180051 分（1 分钱级篡改，验证不被白名单吞掉、词素比较不失敏）',
    async apply(pg) {
      return pg.query(
        `UPDATE project_planning SET doc = jsonb_set(doc, '{budgetItems,1,unitPriceMinor}', '180051')
         WHERE project_id = 'p_par_unicode'`,
      ).catch((err) => ({ error: err.message }));
    },
    expect: { probeIds: ['planning-doc', 'planning-budget-csv', 'planning-export-proposal-md', 'seeded-planning-after-patch'], lexemeHint: true },
  },
  'row-delete': {
    description: '删除供应商 sup_alpha_1 整行',
    async apply(pg) {
      return pg.query(`DELETE FROM context_entities WHERE kind = 'supplier' AND id = 'sup_alpha_1' AND scope = 'tenant:t_alpha'`).catch((err) => ({ error: err.message }));
    },
    expect: { probeIds: ['context-supplier-detail', 'context-suppliers', 'context-overview'] },
  },
  'field-change': {
    description: '把 p_par_unicode 项目名改掉（projects 表列存储）',
    async apply(pg) {
      return pg.query(
        `UPDATE projects SET name = '被篡改的项目名' WHERE id = 'p_par_unicode'`,
      ).catch((err) => ({ error: err.message }));
    },
    expect: { probeIds: ['project-detail-unicode', 'projects-list'] },
  },
};

async function fetchProbe(port, probe, identity, seedResult) {
  const path = probe.dynamic ? resolveDynamicPath(probe.path, seedResult ?? {}) : probe.path;
  const headers = {};
  if (identity.token) headers.authorization = `Bearer ${identity.token}`;
  let bodyBytes = '';
  if (probe.rawBody !== undefined) bodyBytes = probe.rawBody;
  else if (probe.body !== undefined) bodyBytes = JSON.stringify(probe.body);
  const method = probe.method;
  const contentType = probe.body !== undefined || probe.rawBody !== undefined ? (probe.contentType ?? 'application/json') : '';
  if (identity.prove) {
    headers['x-yx-browser-proof'] = identity.prove(method, path, contentType, bodyBytes);
  }
  const init = { method, headers };
  if (bodyBytes) {
    init.body = bodyBytes;
    headers['content-type'] = contentType;
  }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body: buf, text: buf.toString('utf8') };
}

/**
 * 语义活性护栏：这些探针的证明力依赖响应非空/可分页。
 * 返回 null = 通过；返回字符串 = 失败原因。只读 A 侧（两侧已一致）。
 */
const SEMANTIC_GUARDS = {
  'context-references-search': (resp) => {
    const hits = JSON.parse(resp.text)?.hits;
    return Array.isArray(hits) && hits.length > 0 ? null : '检索命中为空——seed 参考文档未生效，排序/检索维度无证明力';
  },
  'context-references-search-limited': (resp) => {
    const hits = JSON.parse(resp.text)?.hits;
    return Array.isArray(hits) && hits.length === 1 ? null : 'limit=1 未截断到 1 条——收窄语义未验证';
  },
  'context-references-list-page1': (resp) => {
    const body = JSON.parse(resp.text);
    return Array.isArray(body?.items) && body.items.length === 2 && body.total >= 3 ? null : `分页第一页非满页（items=${body?.items?.length} total=${body?.total}）——排序/分页维度无证明力`;
  },
  'context-references-list-page2': (resp) => {
    const body = JSON.parse(resp.text);
    return Array.isArray(body?.items) && body.items.length >= 1 ? null : '分页第二页为空——offset 语义未验证';
  },
  'planning-export-proposal-docx': (resp) =>
    resp.status === 200 ? null : `docx 导出未达 200（${resp.status}）——zip 归一化比较未激活，覆盖声明不成立`,
  'planning-export-proposal-md': (resp) =>
    resp.status === 200 ? null : `md 导出未达 200（${resp.status}）——逐字节比较未激活`,
};

async function compareProbe(probe, respA, respB) {
  const diffs = [];
  if (respA.status !== respB.status) {
    diffs.push({ path: '$', kind: 'status', jsonl: { type: 'status', value: respA.status }, pg: { type: 'status', value: respB.status } });
  }
  switch (probe.kind) {
    case 'json':
      diffs.push(...compareJson(respA.text, respB.text));
      break;
    case 'binary':
      diffs.push(...compareBinary(respA, respB));
      break;
    case 'csv':
      diffs.push(...compareText(respA.body, respB.body));
      break;
    case 'export': {
      const { default: JSZip } = await import('jszip');
      if (respA.status !== 200 || respB.status !== 200) {
        // 错误形态按 JSON 对拍。
        diffs.push(...compareJson(respA.text, respB.text));
      } else {
        diffs.push(...await compareZipExport(respA.body, respB.body, { JSZip }));
      }
      break;
    }
    default:
      throw new Error(`未知探针 kind ${probe.kind}`);
  }
  return diffs;
}

async function main() {
  const tamper = args['tamper-case'] ? TAMPERS[args['tamper-case']] : null;
  if (args['tamper-case'] && !tamper) {
    console.error(`未知 tamper case：${args['tamper-case']}（可选：${Object.keys(TAMPERS).join('/')}）`);
    process.exit(2);
  }

  const seedResultBox = { value: null };
  const seedWrapper = async (ctx) => {
    seedResultBox.value = await seedApiWrites(ctx);
    log(`seeded supplier=${seedResultBox.value.seededSupplierId} quote=${seedResultBox.value.seededQuoteId}`);
  };

  const parity = await setupParity({
    databaseUrl,
    workDir: join(workDir, 'parity'),
    seedApiWrites: seedWrapper,
    log,
  });

  // 阴性对照：PG 后端 boot 之后再篡改也行——业务读路径每次都查库。
  // （读路径无缓存是 PG store 的语义；若有缓存，篡改用例本身就是探测缓存的探针。）
  if (tamper) {
    log(`tamper: ${tamper.description}`);
    const { default: pg } = await import('pg');
    // 篡改必须打在 harness 的运行 schema 上（parity.databaseUrl 是 search_path
    // 钉住 scopedUrl）——裸 databaseUrl 连的是默认 search_path（public），
    // 随机 schema 隔离后篡改会打在空气里（实证：三案全 94/94 PASS 的假阴性）。
    const pool = new pg.Pool({ connectionString: parity.databaseUrl, max: 1 });
    try {
      const result = await tamper.apply(pool);
      if (result?.error) log(`tamper SQL error（如实记录，继续运行）：${result.error}`);
      else log(`tamper applied`);
    } finally {
      await pool.end();
    }
  }

  // 逐探针执行
  const report = { probes: [], summary: { total: 0, pass: 0, fail: 0 }, tamperCase: args['tamper-case'] ?? null };
  for (const probe of PROBES) {
    report.summary.total += 1;
    const entry = { id: probe.id, method: probe.method, path: probe.path, ok: false, diffs: [] };
    try {
      const idA = resolveIdentity(probe.identity, parity, 'jsonl');
      const idB = resolveIdentity(probe.identity, parity, 'pg');
      // 浏览器证明 nonce 一次性——每侧各自铸造，同一 nonce 不能跨侧复用。
      const [respA, respB] = [
        await fetchProbe(parity.ports.jsonl, probe, idA, seedResultBox.value),
        await fetchProbe(parity.ports.pg, probe, idB, seedResultBox.value),
      ];
      entry.statuses = [respA.status, respB.status];
      entry.diffs = await compareProbe(probe, respA, respB);
      // health 探针：drivers 是模式证据，不是忽略——两侧各自断言具体值。
      if (probe.asserts === 'drivers') {
        const a = JSON.parse(respA.text);
        const b = JSON.parse(respB.text);
        if (a?.drivers?.authStore !== 'memory') entry.diffs.push({ path: '$.drivers.authStore', kind: 'mode-evidence', jsonl: { type: 'value', value: a?.drivers?.authStore }, pg: { type: 'expected', value: 'memory' } });
        if (b?.drivers?.authStore !== 'postgres') entry.diffs.push({ path: '$.drivers.authStore', kind: 'mode-evidence', jsonl: { type: 'value', value: b?.drivers?.authStore }, pg: { type: 'expected', value: 'postgres' } });
        // drivers 字段本身两侧合法不同——从通用 diff 里移除它的 value 差异。
        entry.diffs = entry.diffs.filter((d) => !(d.path === '$.drivers.authStore' && d.kind === 'value'));
      }
      // 语义活性检查（不是对拍，是「这个探针真的测到了东西」的护栏）：
      // 空集合上的分页/排序对拍是没有证明力的——必须非空才有意义。
      if (entry.diffs.length === 0 && SEMANTIC_GUARDS[probe.id]) {
        const guardError = SEMANTIC_GUARDS[probe.id](respA);
        if (guardError) {
          entry.diffs.push({ path: '$', kind: 'semantic-guard', detail: guardError, jsonl: { type: 'guard', value: respA.status }, pg: { type: 'guard', value: respB.status } });
        }
      }
      entry.ok = entry.diffs.length === 0;
    } catch (err) {
      entry.error = err.message;
      entry.ok = false;
    }
    if (entry.ok) report.summary.pass += 1;
    else report.summary.fail += 1;
    report.probes.push(entry);
  }

  writeFileSync(join(workDir, 'report.json'), JSON.stringify(report, null, 2));
  if (args.json) console.log(JSON.stringify(report, null, 2));

  // 控制台摘要（stderr——stdout 留给 --json）
  for (const p of report.probes) {
    if (p.ok) log(`PASS ${p.id}`);
    else {
      log(`FAIL ${p.id}${p.error ? ` error=${p.error}` : ''} diffs=${p.diffs.length}`);
      for (const d of p.diffs.slice(0, 5)) {
        log(`  ${d.path ?? ''} ${d.kind}: ${d.detail ?? JSON.stringify({ j: d.jsonl, p: d.pg }).slice(0, 200)}`);
      }
    }
  }
  log(`summary: pass=${report.summary.pass} fail=${report.summary.fail} total=${report.summary.total}`);

  await parity.teardown();

  if (tamper) {
    // 阴性对照语义：必须有 FAIL，且 FAIL 的探针命中预期集合。
    const failedIds = new Set(report.probes.filter((p) => !p.ok).map((p) => p.id));
    const expectedHit = tamper.expect.probeIds.some((id) => failedIds.has(id));
    if (report.summary.fail === 0) {
      log('tamper-case FAILED: 篡改后全部探针一致——对拍工具吞掉了篡改');
      process.exit(3);
    }
    if (!expectedHit) {
      log(`tamper-case FAILED: 有 FAIL 但未命中预期探针（预期 ${tamper.expect.probeIds.join('|')}，实际 ${[...failedIds].join(',')}）`);
      process.exit(3);
    }
    log(`tamper-case OK: 篡改被探出（命中 ${tamper.expect.probeIds.filter((id) => failedIds.has(id)).join(',')}）`);
    process.exit(0);
  }

  process.exit(report.summary.fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`[pgparity] fatal: ${err.stack ?? err.message}`);
  process.exit(2);
});
