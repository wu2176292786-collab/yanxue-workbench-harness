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

`--schema` 是可选的导入目标 schema（用于隔离验证，经连接参数 `search_path` 生效）。
注意 pg 会让连接串里的 `options` 参数覆盖代码传入的 options：**显式 `--schema` 与连接串里
任何形式的 `options` 参数同时出现即拒绝启动**（矛盾输入，不猜）；连接后立即验证
`current_schema()` 与显式目标一致，不一致拒绝。`--allow-partial-domains` 允许跳过缺失的
可选域文件（逐文件报告），默认缺少任何业务文件即失败；`--json` 在标准输出追加一份
机器可读报告。开关不接受取值（`--allow-partial-domains=false` 是参数错误）；
取值选项缺值（孤立 `--schema`、`--schema` 后跟另一个开关、`--schema=`）也是参数错误。

## 语义（批次一技术路线，含复审修订）

1. **迁移先行**：复用 `src/db/pool.ts` 的 `createPool`/`runMigrations`，迁移各自提交；
   之后用单一 client、一个事务写全部十四张业务表，任何失败整体回滚——不留半批。
   迁移目录先对照独立必需清单（15 份，不依赖编号连续推断，仓库本来有编号空档），
   缺一即拒绝启动；目标业务表不全时非零退出（runner 对缺目录是静默返回，工具自己校验）。
2. **源只读、按业务事件回放**：七个业务 JSONL（projects / templates / assets / workspaces /
   planning / context / visual）按原文件顺序回放，镜像线上 store 的回放语义，
   但不做任何宽容——坏行、截断、无法解析的操作、形状错误（对象形状的 materials、
   字符串 revision、record 缺 id、外层与内层 id 不一致、deleteAsset 不是字符串、
   同项目物料行 id 重复、visual spec/hero 是 null 与对象之外的垃圾形状、
   context rev/at 不是整数）一律失败。线上本就幂等定义的空操作
   （迟到补丁、指向不存在行的物料批改/删除、重复删除、缺省 rev/at 等）
   逐项计数进报告，不静默。保留有效课程批次回执和私有草稿，按决策回放部分采纳与关闭记录。迁移 018 和 019 必须存在，快照须包含原草稿目录。
3. **跨实体租户一致性**：同一项目的显式非空租户声明（项目 / 策划当前与全部历史版本 /
   视觉 spec）必须一致，矛盾即整批拒绝——归属不可信的数据不能导入。历史版本纳入的
   理由：JSONL 日志里不存在任何「换绑租户」事件，历史与当前归属不同意味着数据在
   不可解释的路径上被改过，「当时的原值」只在没有矛盾时才有资格保留。
   null/缺失视为「无声明」（legacy 合法）。tenant id 值不进报告。
4. **源复核在事务提交前**：目录清单与逐字节哈希在 COMMIT 之前复核，源中途被改走同一
   回滚路径。失败文案诚实：只在「写入之前失败」或「回滚已确认」时承诺目标未变；
   回滚未确认时如实报告「状态不确定」。
5. **以数据库主键判重**：不按行号/时间/行哈希去重。`INSERT … ON CONFLICT (主键) DO NOTHING`
   后在 SQL 内整行比较（JSONB 语义相等 + `IS NOT DISTINCT FROM`）：
   同键同值跳过；同键异值报错并整批回滚。面向空表或同一快照重跑，
   **不做跨快照同步覆盖，从不 UPDATE/DELETE 既有业务行**。判重键必须点名——裸
   `ON CONFLICT DO NOTHING` 会把其他唯一约束冲突（如邀请的 token_hash）吞掉。
6. **报告以数据库为准**：预期按最终数据库主键集合计算；事务内核对本批键集全部落位
   （不一致整批回滚）；逐表报告区分「新增 / 相同跳过 / 冲突 / 触发器新增 / 目标实际行数」，
   失败时尝试计数如实标注「未提交」。
7. **保真**：原时间、版本、归属、空值按原值写入（时间用整数毫秒精确换算，
   不走 `NOW()`；rev 不推进；`joinedAt`/`acceptedAt` 的空值保留）。
   legacy 项目缺失的 `tenantId` 按 null 导入，迁移 011 的历史回填不会在导入后重新套用。
8. **策划历史**：先插当前行（017 触发器自动产生当前版本历史，单独记「触发器新增」），
   再逐版补写此前各版；已存在的版本逐个校验。绝不 `UPDATE revision`——哪怕值相同
   也会再次触发插历史撞主键。删除后重建的项目只有重建后的版本（回放语义）。
   每个版本（不止最终存活版）都必须有正整数 revision 与整数毫秒 updatedAt，
   否则整批拒绝——静默丢弃一个版本等于篡改历史。
9. **视觉**：`hero` 可清空（JSONB null）；hero-only 记录 `spec_revision` 为 0，
   租户按关联项目核对补齐，不拿 `hero.specRevision` 当现行规范版本；
   `updated_at` 取 `spec.updatedAt` 与 `hero.setAt` 的最大值，两者都缺时用固定纪元并计数报告。
10. **金额沿用整数分，按原始数字文本校验**：`JSON.parse` 的 reviver 记录每个数字的
    原文，在有损转换之前判定——`amountMinor` / `unitPriceMinor` / `quantityMilli`
    （任何嵌套深度，覆盖策划当前与全部历史、引用快照、报价各版本）非 null 时必须
    是 JSON 数字且原文为整数小数点形式、不超出安全整数范围：浮点、科学计数、
    字符串（"33"/"33.5" 落库会是 JSONB string）、数组、对象一律整批拒绝。
    `requirements.<字段>.value` 按路径识别（父键为 requirements，不依赖 source/status
    伴随形状）：数字内容同样要求整数小数点形式，字符串内容（budgetBasis='students' 等）
    是多态合法值。`9007199254740993`（JSON.parse 会变 …992）、`33.5`、
    `33.0000000000000001`（会先舍成 33）一律整批拒绝，绝不舍入。
    null / 0 / free / zero_unverified / 待询价状态原样保留。
11. **用户不凭空造**：工作区 owner/member 引用的用户必须在目标库 `users` 表已有可信记录，
    缺失即失败（只报计数，id 不回显）。认证数据（users/sessions/verification_codes）
    没有 JSONL 来源。
12. **错误卫生**：输出只含文件、行号、真实表名、错误类别、约束名与计数；
    连接串、手机号、用户 id、邀请凭证、键名和业务原文不出现在输出里。
    底层异常（连接失败等）不透传 message，只报错误名与系统错误码。
    子表失败报真实表名（workspace_invites / asset_folders），不报域名。

## 退出码

- `0` 成功；
- `1` 数据/冲突/数据库错误。写入未提交且回滚已确认时输出「目标库未被改动」；
  失败发生在写入之前时输出「写入之前」；回滚未能确认时如实输出「目标库状态不确定」。
- `2` 配置错误（缺参数、参数无值、开关带值、schema 矛盾、源目录无业务文件、
  缺业务文件、迁移缺件、迁移不全）。

## 不在导入范围

- `telemetry.jsonl`——使用埋点是独立流，没有 PG 表；
- 认证数据 users / sessions / verification_codes——没有 JSONL 来源；
- 素材/文件二进制——由独立存储驱动负责，业务元数据中的路径按原值保留。

## 验证

```sh
# 回放语义单元测试（不连库）
node --test test/import-jsonl-replay.test.mjs

# 真实 PG 集成测试（本地隔离实例 + 临时 schema；未配置时整体跳过，跳过不算通过）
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
