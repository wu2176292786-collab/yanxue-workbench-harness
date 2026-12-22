#!/usr/bin/env node
/**
 * 路由清单一致性校验（工作包 2-1）。
 *
 * 三个对账方向，任何一边对不上都 FAIL：
 *   1. 机器扫描 src/ 的全部路由注册（单行 + 多行字面量 + 动态拼装）——
 *      catalog.mjs 的 SCAN_EXPECTED 必须解释每一处；
 *   2. catalog 里标 probed/probed-error 的 probe id 必须真实存在于 probes.mjs；
 *   3. LITERAL_ROUTES 的覆盖状态统计输出（PR 说明引用这份输出）。
 *
 * 扫描器是有意的「保守机器」：只认单引号字面量路径（允许跨行），其余全算动态。
 * 宁可误报动态（动态必须逐条解释）不可漏报。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LITERAL_ROUTES, DYNAMIC_ROUTES, SCAN_EXPECTED, coverageStats } from './catalog.mjs';
import { probeIds } from './probes.mjs';

const SRC = new URL('../../src/', import.meta.url).pathname;

function collectTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** 扫描所有 app.(get|post|patch|put|delete) 注册。返回 { literals, dynamics }。 */
function scanRoutes() {
  const literals = [];
  const dynamics = [];
  const re = /app\.(get|post|patch|put|delete)\(\s*(?:'([^']+)'|\n\s*'([^']+)')?/g;
  for (const file of collectTsFiles(SRC)) {
    const rel = file.slice(SRC.length);
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = /app\.(get|post|patch|put|delete)\(/.exec(line);
      if (!m) continue;
      const lineNo = i + 1;
      // 单行字面量：app.get('/path'
      const single = new RegExp(`app\\.${m[1]}\\(\\s*'(/[^']*)'`).exec(line);
      if (single) {
        literals.push({ file: rel, line: lineNo, method: m[1].toUpperCase(), path: single[1] });
        continue;
      }
      // 多行字面量：app.post( 换行 '/path'
      const next = lines[i + 1] ?? '';
      const multi = /^\s*'(\/[^']*)'/.exec(next);
      if (multi && line.trimEnd().endsWith('(')) {
        literals.push({ file: rel, line: lineNo, method: m[1].toUpperCase(), path: multi[1] });
        continue;
      }
      dynamics.push({ file: rel, line: lineNo, method: m[1].toUpperCase(), raw: line.trim().slice(0, 100) });
    }
  }
  return { literals, dynamics };
}

export function checkCatalog() {
  const problems = [];
  const { literals, dynamics } = scanRoutes();

  // ── 对账 1：扫描计数与 SCAN_EXPECTED ──
  if (literals.length !== SCAN_EXPECTED.literalCount) {
    problems.push(`字面量注册计数不符：扫描到 ${literals.length}，SCAN_EXPECTED.literalCount=${SCAN_EXPECTED.literalCount}`);
  }
  if (dynamics.length !== SCAN_EXPECTED.dynamicSites.length) {
    problems.push(`动态注册计数不符：扫描到 ${dynamics.length}，SCAN_EXPECTED.dynamicSites=${SCAN_EXPECTED.dynamicSites.length}`);
  }
  const expectedKeys = new Set(SCAN_EXPECTED.dynamicSites.map((d) => `${d.file}:${d.line}`));
  for (const dyn of dynamics) {
    if (!expectedKeys.has(`${dyn.file}:${dyn.line}`)) {
      problems.push(`动态注册未在 SCAN_EXPECTED 解释：${dyn.file}:${dyn.line} ${dyn.raw}`);
    }
  }
  for (const exp of SCAN_EXPECTED.dynamicSites) {
    if (!dynamics.some((d) => `${d.file}:${d.line}` === `${exp.file}:${exp.line}`)) {
      problems.push(`SCAN_EXPECTED 登记了不存在的动态点：${exp.file}:${exp.line}`);
    }
  }

  // ── 对账 2：扫描到的字面量在 catalog 里有对应行 ──
  const catalogKeys = new Set(LITERAL_ROUTES.map((r) => `${r.method} ${r.path}`));
  const unmatched = [];
  for (const lit of literals) {
    if (!catalogKeys.has(`${lit.method} ${lit.path}`)) {
      unmatched.push(`${lit.method} ${lit.path} (${lit.file}:${lit.line})`);
    }
  }
  if (unmatched.length) {
    problems.push(`扫描到的字面量路由在 catalog 缺失：\n  ${unmatched.join('\n  ')}`);
  }
  // catalog 里的字面量也必须真实存在（防 catalog 编造）。
  const scanKeys = new Set(literals.map((l) => `${l.method} ${l.path}`));
  const phantom = LITERAL_ROUTES.filter((r) => !scanKeys.has(`${r.method} ${r.path}`))
    .map((r) => `${r.method} ${r.path}（catalog 标注 file=${r.file}）`);
  if (phantom.length) {
    problems.push(`catalog 登记了扫描不到的路由（动态拼装的路由不应进字面量表；确属动态需改注）：\n  ${phantom.join('\n  ')}`);
  }

  // ── 对账 3：probe id 真实存在 ──
  const ids = new Set(probeIds());
  const allRoutes = [...LITERAL_ROUTES, ...DYNAMIC_ROUTES];
  const missingProbe = allRoutes.filter((r) => r.probe && !ids.has(r.probe)).map((r) => `${r.method} ${r.path} → probe '${r.probe}' 不存在`);
  if (missingProbe.length) {
    problems.push(`catalog 引用了不存在的探针：\n  ${missingProbe.join('\n  ')}`);
  }
  // probed 状态必须有 probe id。
  const noProbe = LITERAL_ROUTES.filter((r) => (r.coverage === 'probed' || r.coverage === 'probed-error') && !r.probe).map((r) => `${r.method} ${r.path}`);
  if (noProbe.length) {
    problems.push(`标 ${'probed/probed-error'} 但没有 probe id：\n  ${noProbe.join('\n  ')}`);
  }
  // mode-dependent / out-of-scope 必须有 reason 或 note。
  const noReason = LITERAL_ROUTES.filter((r) => (r.coverage === 'mode-dependent' || r.coverage === 'out-of-scope') && !r.reason && !r.note).map((r) => `${r.method} ${r.path}`);
  if (noReason.length) {
    problems.push(`mode-dependent/out-of-scope 缺少理由：\n  ${noReason.join('\n  ')}`);
  }

  return { problems, literals, dynamics, stats: coverageStats() };
}

if (process.argv[1] && process.argv[1].endsWith('catalog-probe.mjs')) {
  const { problems, literals, dynamics, stats } = checkCatalog();
  console.log(`扫描：字面量 ${literals.length} / 动态 ${dynamics.length}（catalog 声明 ${SCAN_EXPECTED.literalCount}/${SCAN_EXPECTED.dynamicSites.length}）`);
  console.log(`覆盖统计：${JSON.stringify(stats.byCoverage)}`);
  console.log(`认证类别：${JSON.stringify(stats.byAuth)}`);
  if (problems.length) {
    console.error(`\ncatalog 对账 FAIL（${problems.length} 组问题）：`);
    for (const p of problems) console.error(`- ${p}`);
    process.exit(1);
  }
  console.log('catalog 对账 PASS');
}
