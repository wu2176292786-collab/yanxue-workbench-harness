# JSONL → PostgreSQL 离线导入工具（批次一）

把研学后端的 JSONL 业务快照导入 PostgreSQL。**本批次只有导入工具**：逐接口对比读、
增量同步、生产切换都不在其中（见计划批次四）。

## 用法

```sh
node scripts/import-jsonl-to-pg.mjs \
  --source /path/to/snapshot-dir \
  --database-url postgres://user:pass@host:5432/dbname \
  [--schema some_schema] [--allow-partial-domains] [--json]
```

环境变量等价物：`YX_IMPORT_SOURCE_DIR` / `YX_IMPORT_DATABASE_URL` / `YX_IMPORT_SCHEMA`。

`--schema` 是可选的导入目标 schema（用于隔离验证，经连接参数 `search_path` 生效）；
`--allow-partial-domains` 允许跳过缺失的可选域文件（逐文件报告），默认缺少任何业务文件即失败；
`--json` 在标准输出追加一份机器可读报告。

## 语义（批次一技术路线）

1. **迁移先行**：复用 `src/db/pool.ts` 的 `createPool`/`runMigrations`，迁移各自提交；
   之后用单一 client、一个事务写全部十二张业务表，任何失败整体回滚——不留半批。
   迁移目录缺失或目标业务表不全时非零退出（runner 对缺目录是静默返回，工具自己校验）。
2. **源只读、按业务事件回放**：七个业务 JSONL（projects / templates / assets / workspaces /
   planning / context / visual）按原文件顺序回放，镜像线上 store 的回放语义，
   但不做任何宽容——坏行、截断、无法解析的操作、缺 record 的事件一律失败。
   构造 store 时的副作用（模板播种、context/visual 压缩、planning 补换行）一概不发生。
3. **以数据库主键判重**：不按行号/时间/行哈希去重。`INSERT … ON CONFLICT DO NOTHING` 后
   在 SQL 内整行比较（JSONB 语义相等 + `IS NOT DISTINCT FROM`）：
   同键同值跳过；同键异值报错并整批回滚。面向空表或同一快照重跑，
   **不做跨快照同步覆盖，从不 UPDATE/DELETE 既有业务行**。
4. **保真**：原时间、版本、归属、空值按原值写入（时间用整数毫秒精确换算，
   不走 `NOW()`；rev 不推进；`joinedAt`/`acceptedAt` 的空值保留）。
   legacy 项目缺失的 `tenantId` 按 null 导入，迁移 011 的历史回填不会在导入后重新套用。
5. **策划历史**：先插当前行（017 触发器自动产生当前版本历史），再逐版补写此前各版；
   已存在的版本逐个校验。绝不 `UPDATE revision`——哪怕值相同也会再次触发插历史撞主键。
   删除后重建的项目只有重建后的版本（回放语义）。
6. **视觉**：`hero` 可清空（JSONB null）；hero-only 记录 `spec_revision` 为 0，
   租户按关联项目核对补齐，不拿 `hero.specRevision` 当现行规范版本；
   `updated_at` 取 `spec.updatedAt` 与 `hero.setAt` 的最大值，两者都缺时用固定纪元并计数报告。
7. **金额沿用整数分**：`amountMinor` / `unitPriceMinor` / `quantityMilli` / `budgetPerHead`
   逐字段扫描（含策划当前与全部历史、引用快照、报价各版本），浮点或超出安全整数范围
   整批拒绝，绝不舍入。null / 0 / free / zero_unverified / 待询价状态原样保留。
8. **用户不凭空造**：工作区 owner/member 引用的用户必须在目标库 `users` 表已有可信记录，
   缺失即失败。认证数据（users/sessions/verification_codes）没有 JSONL 来源。
9. **错误卫生**：输出只含文件、行号、表名、错误类别与约束名；
   连接串、手机号、邀请凭证、业务原文不出现在输出里。

## 退出码

- `0` 成功；
- `1` 数据/冲突/数据库错误（目标库未被改动）；
- `2` 配置错误（缺参数、源目录无业务文件、缺业务文件、迁移不全）。

## 不在导入范围

- `telemetry.jsonl`——使用埋点是独立流，没有 PG 表；
- 认证数据 users / sessions / verification_codes——没有 JSONL 来源；
- 素材/文件二进制——由独立存储驱动负责，业务元数据中的路径按原值保留。

## 验证

```sh
# 回放语义单元测试（不连库）
node --test test/import-jsonl-replay.test.mjs

# 真实 PG 集成测试（本地隔离实例 + 临时 schema；未配置时跳过）
YX_TEST_DATABASE_URL=postgres://postgres@localhost:55499/yx_import_test \
  node --test test/import-jsonl-pg.test.mjs
```

本地起一个隔离实例（任选其一）：

```sh
# Homebrew postgres
initdb -D /tmp/yx-pgdata -U postgres --encoding=UTF8 --locale=C
pg_ctl -D /tmp/yx-pgdata -o "-p 55499 -k /tmp" -l /tmp/yx-pg.log start
psql -h /tmp -p 55499 -U postgres -c "CREATE DATABASE yx_import_test;"

# 或 docker postgres
docker run -d --name yx-import-pg -p 55499:5432 -e POSTGRES_PASSWORD=test postgres:17
docker exec yx-import-pg psql -U postgres -c "CREATE DATABASE yx_import_test;"
```
