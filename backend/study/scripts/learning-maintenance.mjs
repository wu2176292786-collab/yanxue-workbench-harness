/** 离线工具。显式指定一个库，禁止把回执文件保存在可由浏览器下载的业务资料目录。 */
import { parseArgs } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createPool } from '../src/db/pool.ts';
import { JsonlContextStore, PostgresContextStore } from '../src/context/store.ts';
import { listPurgeReceipts, replayPurgeReceipt } from '../src/learning/purge.ts';
import { newId } from '../src/learning/ledger.ts';
import { fingerprint } from '../src/learning/policy.ts';

/** 旧租户库原地保留，不将旧库中名为 memory 的记录提升为企业共享内容。 */
export async function inventory(store, apply = false) {
  const keys = new Set();
  for (const kind of ['learning_memory', 'learning_method', 'learning_ledger']) {
    for (const scope of await store.scopes(kind)) keys.add(scope);
  }
  const result = [];
  for (const scope of keys) {
    if (/^learning:(shared|personal)\//.test(scope)) continue;
    const counts = async () => {
      const memories = await store.entries(scope, 'learning_memory');
      return {
        entries: memories.reduce((sum, r) => sum + (r.record.entries?.length ?? 0), 0),
        methods: (await store.list(scope, 'learning_method')).length,
        ledger: (await store.list(scope, 'learning_ledger')).length,
      };
    };
    result.push(
      await store.transaction(scope, async () => {
        const before = await counts();
        const confirmed = /^tenant:[a-zA-Z0-9_.-]+$/.test(scope);
        let missing = 0,
          updated = 0,
          quarantined = 0;
        for (const { id, record, rev } of await store.entries(scope, 'learning_memory')) {
          if (
            !confirmed ||
            !['user', 'memory'].includes(id) ||
            record.target !== id ||
            !Array.isArray(record.entries) ||
            record.entries.some((x) => typeof x !== 'string') ||
            new Set(record.entries).size !== record.entries.length
          ) {
            quarantined++;
            continue;
          }
          if (record.entryIds !== undefined) {
            if (
              !Array.isArray(record.entryIds) ||
              record.entryIds.length !== record.entries.length ||
              new Set(record.entryIds).size !== record.entries.length
            )
              quarantined++;
            continue;
          }
          missing++;
          if (apply) {
            const entryIds = record.entries.map(() => newId('me', Date.now()));
            if (
              (await store.put(scope, 'learning_memory', id, { ...record, entryIds, migratedIds: true }, rev)) === null
            )
              throw Error('记录版本已变化');
            updated++;
          }
        }
        const after = await counts();
        if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('计数不一致，已回滚当前作用域');
        return {
          scopeHash: fingerprint(scope),
          ownership: confirmed ? 'personal' : 'unresolved',
          before,
          after,
          missing,
          updated,
          quarantined,
        };
      }),
    );
  }
  return result;
}

const context = (store, scope) => ({ store, scope, actor: 'lifecycle', origin: 'lifecycle', now: Date.now });
export async function exportReceipts(store, file) {
  const rows = [];
  for (const scope of await store.scopes('learning_purge')) {
    for (const receipt of await listPurgeReceipts(context(store, scope))) rows.push({ scope, receipt });
  }
  writeFileSync(file, JSON.stringify({ version: 1, rows }) + '\n', { flag: 'wx', mode: 0o600 });
  return { exported: rows.length };
}
export async function replayReceipts(store, file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (data?.version !== 1 || !Array.isArray(data.rows)) throw Error('清除回执文件格式错误');
  for (const { scope, receipt } of data.rows) {
    if (typeof scope !== 'string' || !scope) throw Error('回执缺少作用域');
    const result = await replayPurgeReceipt(context(store, scope), receipt);
    if (result.status !== 'completed') throw Error('清除未完成，禁止开放数据');
  }
  return { replayed: data.rows.length };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      jsonl: { type: 'string' },
      postgres: { type: 'boolean' },
      file: { type: 'string' },
      apply: { type: 'boolean' },
    },
  });
  const [action] = positionals;
  if (
    positionals.length !== 1 ||
    !['inventory', 'export', 'replay'].includes(action) ||
    !!values.jsonl === !!values.postgres ||
    (action !== 'inventory' && !values.file) ||
    (action === 'replay' && !values.apply) ||
    (action === 'export' && values.apply)
  ) {
    throw Error(
      '用法 node scripts/learning-maintenance.mjs inventory [--apply] | export --file 文件 | replay --file 文件 --apply，另加 --jsonl 路径 或 --postgres',
    );
  }
  if (values.jsonl && !existsSync(values.jsonl)) throw Error('指定的 JSONL 不存在');
  if (values.postgres && !process.env.DATABASE_URL) throw Error('未配置 DATABASE_URL');
  const pool = values.postgres ? createPool(process.env.DATABASE_URL) : null;
  try {
    const store = pool
      ? new PostgresContextStore(pool)
      : new JsonlContextStore(values.jsonl, { readOnly: !values.apply });
    const result =
      action === 'inventory'
        ? await inventory(store, values.apply)
        : action === 'export'
          ? await exportReceipts(store, values.file)
          : await replayReceipts(store, values.file);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool?.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(
      e instanceof Error && /^(用法|指定|未配置|清除|记录版本|计数|回执)/.test(e.message)
        ? e.message
        : '操作失败，请核对离线存储及回执。',
    );
    process.exitCode = 1;
  });
