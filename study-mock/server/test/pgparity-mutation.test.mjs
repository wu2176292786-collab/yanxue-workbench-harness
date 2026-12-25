/**
 * 对拍工具的 mutation 验证（工作包 2-1 验收：「变更工具断言逻辑→阴性对照失败能被测试捕获」）。
 *
 * 需要 YX_TEST_DATABASE_URL（真实 PG）；缺失时整体跳过——跳过不算通过。
 *
 * 设计（多通道检测背景下的诚实语义）：
 *   - M1（盲化 compareJson——JSON 通道全盲）：money 篡改不再被 JSON 探针探出，
 *     但 csv/xlsx 导出通道独立，篡改仍然 FAIL、tamper-case 仍判 OK（exit 0）。
 *     测试断言：失败集合里没有任何 json 类探针、但有 csv/xlsx 探针——
 *     证明管道确实执行了变异后的逻辑（不是变异根本没生效造成的假阳性证据）。
 *   - M2（全盲——所有比较函数返回空）：tamper-case 必须 exit 3
 *     （「篡改后全部一致——工具吞掉篡改」），证明阴性对照机制本身是活的。
 *   - M0（对照）：原工具跑 tamper-case exit 0。
 *
 * 每个用例都是完整 harness 运行（boot 两侧 + 导入 + 85 探针），成本高但不可省：
 * mutation 验证的意义就是端到端证明。
 */
import { fileURLToPath } from 'node:url';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SERVER_ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUN = join(SERVER_ROOT, 'scripts', 'pgparity', 'run.mjs');
const TEST_URL = process.env.YX_TEST_DATABASE_URL;

function runParity({ workDir, tamperCase = null, compareModule = null, timeoutMs = 300000 }) {
  const args = [RUN, '--database-url', TEST_URL, '--work-dir', workDir];
  if (tamperCase) args.push('--tamper-case', tamperCase);
  const env = { ...process.env };
  if (compareModule) env.PGPARITY_COMPARE_MODULE = compareModule;
  // run.mjs 的日志全走 stderr（stdout 留给 --json）——必须无条件合并两路，
  // 不能用 execFileSync 的「成功只给 stdout」语义（M0 exit 0 时 stderr 拿不到，
  // 断言永远空串假失败）。
  const result = spawnSync('node', args, { env, timeout: timeoutMs, stdio: 'pipe' });
  const code = result.status ?? (result.error ? -1 : 0);
  const output = `${result.stdout?.toString() ?? ''}\n${result.stderr?.toString() ?? ''}`;
  return { code, output };
}

function mutantCompare(source, mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'pgpar-mutant-'));
  // 变异体必须自包含或能找到 lexjson——把 compare.mjs 的 lexjson import 换成绝对路径。
  let text = readFileSync(join(SERVER_ROOT, 'scripts', 'pgparity', 'compare.mjs'), 'utf8');
  text = text.replace(
    "from './lexjson.mjs'",
    `from ${JSON.stringify('file://' + join(SERVER_ROOT, 'scripts', 'pgparity', 'lexjson.mjs'))}`,
  );
  text = mutate(text);
  const path = join(dir, 'compare-mutant.mjs');
  writeFileSync(path, text);
  return path;
}

describe('对拍工具 mutation 验证', { skip: !TEST_URL }, () => {
  test('M0 对照：原工具 money 篡改 exit 0（篡改被探出）', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'pgpar-m0-'));
    const { code, output } = runParity({ workDir, tamperCase: 'money' });
    assert.equal(code, 0, `M0 对照失败 exit=${code}\n${output.slice(-800)}`);
    assert.match(output, /tamper-case OK/);
    rmSync(workDir, { recursive: true, force: true });
  });

  test('M1 盲化 compareJson：JSON 通道失效但 csv/xlsx 通道仍探出篡改', () => {
    const mutant = mutantCompare(null, (text) => {
      // 盲化：compareJson 永远返回空 diff（一行替换，断言逻辑被阉割）
      return text.replace(
        /export function compareJson\(textA, textB\) \{/,
        'export function compareJson(textA, textB) {\n  if (true) return [];',
      );
    });
    const mutatedSource = readFileSync(mutant, 'utf8');
    assert.match(mutatedSource, /if \(true\) return \[\];/, '变异没有生效——测试无意义');

    const workDir = mkdtempSync(join(tmpdir(), 'pgpar-m1-'));
    const { code, output } = runParity({ workDir, tamperCase: 'money', compareModule: mutant });
    rmSync(workDir, { recursive: true, force: true });
    // 篡改仍被 csv/xlsx 通道探出 → tamper-case OK（exit 0）
    assert.equal(code, 0, `M1 exit=${code}（csv/xlsx 通道应独立探出篡改）\n${output.slice(-800)}`);
    // JSON 通道必须盲掉：失败探针里没有 planning-doc（JSON 探针），有 budget-csv/xlsx
    assert.doesNotMatch(output, /FAIL planning-doc\b/, 'JSON 探针在盲化后仍报失败——变异未生效或管道未用变异模块');
    assert.match(output, /FAIL planning-budget-csv/, 'csv 通道应探出篡改');
    rmSync(mutant, { force: true });
    rmSync(join(mutant, '..'), { recursive: true, force: true });
  });

  test('M2 全盲：tamper-case 必须 exit 3（阴性对照机制活体证明）', () => {
    const mutant = mutantCompare(null, (text) => {
      let out = text.replace(
        /export function compareJson\(textA, textB\) \{/,
        'export function compareJson(textA, textB) {\n  if (true) return [];',
      );
      out = out.replace(
        /export function compareBinary\(respA, respB\) \{/,
        'export function compareBinary(respA, respB) {\n  if (true) return [];',
      );
      out = out.replace(
        /export function compareText\(bufA, bufB\) \{/,
        'export function compareText(bufA, bufB) {\n  if (true) return [];',
      );
      // compareZipExport 是 async——同样盲化
      out = out.replace(
        /export async function compareZipExport\(bufA, bufB, \{ JSZip \}\) \{/,
        'export async function compareZipExport(bufA, bufB, { JSZip }) {\n  if (true) return [];',
      );
      return out;
    });
    const mutatedSource = readFileSync(mutant, 'utf8');
    const blindCount = (mutatedSource.match(/if \(true\) return \[\];/g) ?? []).length;
    assert.equal(blindCount, 4, `变异生效数不符（${blindCount}/4）——测试无意义`);

    const workDir = mkdtempSync(join(tmpdir(), 'pgpar-m2-'));
    const { code, output } = runParity({ workDir, tamperCase: 'money', compareModule: mutant });
    rmSync(workDir, { recursive: true, force: true });
    assert.equal(code, 3, `M2 exit=${code}（全盲工具必须被阴性对照判死）\n${output.slice(-800)}`);
    assert.match(output, /吞掉了篡改|全部探针一致/, '阴性对照的死亡宣告缺席');
    rmSync(mutant, { force: true });
  });
});
