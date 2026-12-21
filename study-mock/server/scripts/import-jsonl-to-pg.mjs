#!/usr/bin/env node
/**
 * JSONL → PostgreSQL 离线导入工具（批次一：仅导入工具，不做对比读/切换/增量）。
 *
 * 用法：
 *   node scripts/import-jsonl-to-pg.mjs \
 *     --source /path/to/snapshot-dir \
 *     --database-url postgres://user:pass@host:5432/dbname \
 *     [--schema some_schema] [--allow-partial-domains] [--json]
 *
 * 环境变量等价物：YX_IMPORT_SOURCE_DIR、YX_IMPORT_DATABASE_URL、YX_IMPORT_SCHEMA。
 *
 * 语义：
 * - 先跑迁移（各自提交），再在一个事务里写全部十二张业务表；任何失败整体回滚，不留半批。
 * - 面向空表或同一份快照重跑：同键同值跳过；同键异值报错回滚，绝不覆盖。
 * - 源目录只读，导入前后逐字节校验；工作区引用的用户必须在目标库已有可信记录，缺失即失败。
 * - 埋点（telemetry.jsonl）、认证数据（users/sessions）、文件二进制不在导入范围。
 *
 * 退出码：0 成功；1 数据/冲突/数据库错误；2 配置错误（缺参数、源目录无业务文件、迁移不全）。
 * 错误输出只含文件、行号、表名与错误类别，不含连接串、手机号、邀请凭证或业务原文。
 */
import { importJsonlToPg, ImportDataError } from './import-jsonl-core.mjs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq >= 0) args[arg.slice(2, eq)] = arg.slice(eq + 1);
      else if (['allow-partial-domains', 'json', 'help'].includes(arg.slice(2))) args[arg.slice(2)] = true;
      else args[arg.slice(2)] = argv[++i];
    } else {
      args._.push(arg);
    }
  }
  return args;
}

function fail(exitCode, lines) {
  for (const line of lines) console.error(line);
  process.exit(exitCode);
}

const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log('用法：node scripts/import-jsonl-to-pg.mjs --source <目录> --database-url <连接串> [--schema <名>] [--allow-partial-domains] [--json]');
  console.log('环境变量：YX_IMPORT_SOURCE_DIR / YX_IMPORT_DATABASE_URL / YX_IMPORT_SCHEMA');
  process.exit(0);
}

const source = args.source ?? process.env.YX_IMPORT_SOURCE_DIR;
const databaseUrl = args['database-url'] ?? process.env.YX_IMPORT_DATABASE_URL;
const schema = args.schema ?? process.env.YX_IMPORT_SCHEMA;

if (!source || !databaseUrl) {
  fail(2, [
    '缺少必要配置：',
    ...(source ? [] : ['  · 源目录（--source 或 YX_IMPORT_SOURCE_DIR）']),
    ...(databaseUrl ? [] : ['  · 目标连接（--database-url 或 YX_IMPORT_DATABASE_URL）']),
  ]);
}

try {
  const report = await importJsonlToPg({
    sourceDir: source,
    databaseUrl,
    schema,
    allowPartialDomains: Boolean(args['allow-partial-domains']),
  });
  if (args.json) console.log(JSON.stringify(report, null, 2));
  console.log('导入完成。');
  process.exit(0);
} catch (err) {
  if (err?.name === 'ImportConfigError') {
    fail(2, [`配置错误：${err.message}`]);
  }
  if (err instanceof ImportDataError || err?.name === 'ImportDataError') {
    const parts = [`导入失败（${err.category}）：${err.message}`];
    const loc = [err.file ? `文件 ${err.file}` : null, err.line ? `第 ${err.line} 行` : null, err.table ? `表 ${err.table}` : null]
      .filter(Boolean)
      .join(' · ');
    if (loc) parts.push(`位置：${loc}`);
    parts.push('目标业务数据未被改动（已回滚/未写入）。');
    fail(1, parts);
  }
  // 数据库连接等底层错误：只输出错误名与类别化信息，连接串不在这里（pg 错误本身不含连接串，但 message 可能带主机名，按运维需要保留）。
  console.error(`导入失败（unexpected_error）：${err?.message ?? String(err)}`);
  process.exit(1);
}
