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
 * - 源目录只读：目录清单与逐字节哈希在事务提交前复核，源中途被改同一回滚路径。
 * - 显式 --schema 与连接串里的 options 参数矛盾即拒绝；连接后验证 current_schema()。
 * - 埋点（telemetry.jsonl）、认证数据（users/sessions）、文件二进制不在导入范围。
 *
 * 退出码：0 成功；1 数据/冲突/数据库错误；2 配置错误（缺参数、参数无值、源目录无业务文件、迁移不全）。
 * 错误输出只含文件、行号、真实表名、错误类别、约束名与计数；
 * 连接串、手机号、用户 id、邀请凭证、键名和业务原文不出现在输出里。
 */
import { importJsonlToPg, ImportDataError } from './import-jsonl-core.mjs';

const BOOLEAN_FLAGS = new Set(['allow-partial-domains', 'json', 'help']);
const VALUE_FLAGS = new Set(['source', 'database-url', 'schema']);

function parseArgs(argv) {
  const args = { _: [] };
  const errors = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      args._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq >= 0) {
      const name = arg.slice(2, eq);
      const value = arg.slice(eq + 1);
      if (BOOLEAN_FLAGS.has(name)) {
        errors.push(`开关 --${name} 不接受取值（写成 --${name} 或去掉这个开关）`);
      } else if (!value) {
        errors.push(`选项 --${name} 的值不能为空`);
      } else {
        args[name] = value;
      }
      continue;
    }
    const name = arg.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      args[name] = true;
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      const next = argv[i + 1];
      // 孤立选项或后面跟的是另一个开关：拒绝，绝不静默当未提供。
      if (next === undefined || next.startsWith('--')) {
        errors.push(`选项 --${name} 缺少值`);
      } else {
        args[name] = next;
        i += 1;
      }
      continue;
    }
    // 未知选项也按「可能需要值」消费，保持简单；未知值不影响语义。
    args[name] = argv[++i];
  }
  return { args, errors };
}

function fail(exitCode, lines) {
  for (const line of lines) console.error(line);
  process.exit(exitCode);
}

const { args, errors: argErrors } = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log('用法：node scripts/import-jsonl-to-pg.mjs --source <目录> --database-url <连接串> [--schema <名>] [--allow-partial-domains] [--json]');
  console.log('环境变量：YX_IMPORT_SOURCE_DIR / YX_IMPORT_DATABASE_URL / YX_IMPORT_SCHEMA');
  console.log('注意：显式 --schema 与连接串里的 options 参数矛盾即拒绝；开关不接受取值。');
  process.exit(0);
}

if (argErrors.length) {
  fail(2, ['参数错误：', ...argErrors.map((e) => `  · ${e}`)]);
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
    allowPartialDomains: args['allow-partial-domains'] === true,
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
    // 诚实文案：只在「数据库从未执行写入」或「回滚已确认」时承诺目标未变；
    // 回滚未确认时如实说状态不确定。
    if (!err.inTransaction) {
      parts.push('目标业务数据未被改动（失败发生在写入之前）。');
    } else if (err.rolledBack) {
      parts.push('目标业务数据未被改动（写入未提交，已回滚）。');
    } else {
      parts.push('目标库状态不确定：写入失败且回滚未能确认，请人工核查。');
    }
    fail(1, parts);
  }
  // 底层异常（连接失败、权限、磁盘等）：一律脱敏，不透传 message——
  // 主机名、路径、环境细节都可能在里面。运维排障看服务器侧日志。
  const code = typeof err?.code === 'string' ? ` code=${err.code}` : '';
  console.error(`导入失败（unexpected_error）：${err?.name ?? 'Error'}${code}（详细信息已脱敏，请查服务器侧日志）`);
  process.exit(1);
}
