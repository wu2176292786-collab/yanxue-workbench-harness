/**
 * 迁移执行器（对拍/测试基建）：对指定连接串跑 src/db/pool.ts 的 runMigrations。
 *
 * 为什么单独一个文件：tsx -e 的 eval 脚本按 CJS 编译，顶层 await 直接报语法错；
 * 迁移+用户预插+导入的顺序约束（导入器在写入前校验引用用户在库）要求
 * 迁移必须能在导入之前独立触发。
 *
 * 用法：node --import tsx scripts/pgparity/run-migrations.mjs --database-url postgres://…
 * （或直接 tsx scripts/pgparity/run-migrations.mjs …）
 */
import { fileURLToPath } from 'node:url';
import { createPool, runMigrations } from '../../src/db/pool.ts';

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith('--')) args[process.argv[i].slice(2)] = process.argv[++i];
}
const databaseUrl = args['database-url'];
if (!databaseUrl) {
  console.error('缺 --database-url');
  process.exit(2);
}
const migrationsDir = fileURLToPath(new URL('../../migrations/', import.meta.url));
const pool = createPool(databaseUrl);
try {
  const result = await runMigrations(pool, migrationsDir);
  console.log(`migrations ok: applied=${result.applied.length} already=${result.alreadyApplied}`);
} finally {
  await pool.end();
}
