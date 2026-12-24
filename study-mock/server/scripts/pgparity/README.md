# pgparity — PG 切换对比读工具（工作包 2-1）

服务级对拍（differential comparison）主验证 + store/import 不变量次验证。
回答一个问题：**同一份数据，JSONL 模式与 PostgreSQL 模式的研学后端，
对外行为是否逐字节一致？** 一致是切换安全的前提；不一致必须能精确定位。

## 威胁模型与裁决记录

| 裁决 | 结论 | 理由 |
|---|---|---|
| 对拍形态 | 服务级 HTTP 对拍为主 | 存储语义的全部消费者是 HTTP 面；store 层对拍测不到序列化/视图组装/鉴权分叉 |
| 两侧 boot | 内存侧用 `boot-memory.mjs` 包装器，PG 侧用**原封不动的 `src/index.ts`** | PG 侧是被测的生产路径，一行不许改；内存侧的唯一分歧是 MemoryAuthStore 播种 |
| auth 播种 | 内存侧经 `MemoryAuthStore.createUser` 预种确定性用户 u_f1/u_f2/u_f3；PG 侧 SQL 预插同 id 用户 | 内存模式没有也不可能有 auth 的 JSONL 来源（生产事实）；业务行引用用户必须在 auth 侧存在，否则 maskPhone 富化等非存储语义分叉。播种接口与运行时登录创建用户是同一个方法 |
| 快照时点 | 登录/补种完成后整目录 `cp -rp`（保时间戳） | bootstrap 个人空间写入随机 id——拷贝在写入之后，两侧自然一致；etag 派生自 mtime，保留时间戳才能比 etag |
| 补种 | 经真实 API 写路径（浏览器证明=用户 actor）补有效形状 | 导入 fixture 是回放形态（面向导入器验收），部分字段形状不满足活读 API；补种写入在拷贝之前，两侧吃同一份拷贝 |
| 写后重读响应 | 不做对拍 | seed 写响应含服务端时间戳；对拍的是写后重读的存储语义 |
| 数字比较 | 词素保持解析（lexjson） | `100` vs `100.0` 是 FAIL 不是归一化；`"…分"` 字符串与数字不等价；数组顺序敏感，对象键序不敏感 |
| 归一化 | 按路径级、双向、逐条写理由；禁止全局正则 | 见 compare.mjs 的 NORMALIZE_RULES——目前只有会话 token 与 `generatedAt` 两处 |
| 导出物 | zip 条目集合 + 逐条内容 sha256 + docProps ISO 时间戳显式归一化 | 「binary skip」是禁止项；时间元数据是生成时点不是数据 |
| 浏览器证明 | 不用 YX_LOCAL_TRUST_BROWSER | 那会强制一切请求 actor=user，Agent 脱敏（供应商电话/地址隐去）的 actor 分叉语义就测不到 |
| 数据库 | harness 每次运行 CREATE 一个随机隔离 schema（pgparity_run_<hex>），public 与其他 schema 不动；启动时顺手回收本工具遗留的 pgparity_run_* schema | 补种 id 每次随机——隔离 schema 保证每次干净起步，不再需要「整个库一次性」。database-url 仍**不应指向任何有生产数据的库**：对拍探针写真实业务行，随机 schema 只保护库内其他 schema 不被清空 |

## 组成

```
scripts/pgparity/
  lexjson.mjs        词素保持 JSON 解析/比较（对拍核心）
  compare.mjs        比较引擎：json/binary/csv/zip-export + 显式归一化规则表
  mint.mjs           租户 JWT / 浏览器证明铸造（测试常量密钥，不连生产）
  fixture.mjs        合成快照生成（七份 JSONL；复用批次一 fixture 改造）
  boot-memory.mjs    内存侧 boot 包装器（与 src/index.ts 内存分支同构 + auth 播种）
  catalog.mjs        路由清单（受评审交付物）：LITERAL 165 + DYNAMIC 23（注册 183 处展开 188 条，2026-12-24 制版任务查询合入后实测），逐条覆盖状态
  catalog-probe.mjs  清单一致性校验（扫描 src/ 三向对账）
  seeds.mjs          API 补种（供应商/服务/报价/策划/视觉规范）
  probes.mjs         94 条探针定义 + 身份解析
  harness.mjs        编排：快照→boot→登录→补种→拷贝→迁移→预插→导入→boot PG
  run.mjs            执行器：逐探针对拍 + 阴性对照模式 + 报告
  README.md          本文件
test/
  pgparity-store.test.mjs            store/import 不变量（JSONL 守护/工作区往返/PG 消失不回退）
  pgparity-auth-lifecycle.test.mjs   auth 生命周期（PG 跨重启存活/logout/内存失忆对照）
  pgparity-mutation.test.mjs         对拍工具 mutation 验证
```

## 运行

前置：一个**一次性测试库**（会被 DROP SCHEMA 清空）。

```bash
# 基线对拍（94 探针）
# database-url 也可以走环境变量 PGPARITY_DATABASE_URL——避免含密码连接串出现在 ps 输出里
node scripts/pgparity/run.mjs --database-url postgres://study:pw@host:5432/pgparity \
  --work-dir /tmp/pgparity-run [--json]

# 阴性对照（篡改必须被探出并定位）
node scripts/pgparity/run.mjs --database-url … --tamper-case money        # 1 分钱级篡改
node scripts/pgparity/run.mjs --database-url … --tamper-case row-delete   # 整行删除
node scripts/pgparity/run.mjs --database-url … --tamper-case field-change # 字段篡改

# 路由清单对账（不需要数据库）
node scripts/pgparity/catalog-probe.mjs

# store/auth/mutation 测试
YX_TEST_DATABASE_URL=postgres://…/pgparity node --test \
  test/pgparity-store.test.mjs test/pgparity-auth-lifecycle.test.mjs test/pgparity-mutation.test.mjs
```

退出码：基线 0=全一致 1=有差异 2=编排/配置错误；tamper-case 0=篡改被探出 3=工具吞掉篡改。

## 探针覆盖维度（任务卡验收 3）

- 公共读面：health（drivers.authStore 两侧分别断言 memory/postgres——是模式证据不是忽略）、materials、image-capabilities、template-refs
- legacy 会话 Bearer：workspace 全家族（列表/详情/成员/邀请/overview，含 maskPhone 富化的播种语义用例）、项目、素材
- 租户 JWT：项目/模板/素材/context/planning/visual/studio/files 全家族
- agent vs user actor 对：context 供应商脱敏（无证明=agent 脱敏 vs 浏览器证明=user 完整，两两各自对拍）
- 跨租户：t_beta 读 t_alpha 项目/供应商/文件（隔离语义两侧一致）
- 错误形态：无鉴权、未知路由、无效 JSON、404、409、403、503（逐项两侧同形态）
- Unicode/emoji/制表符/null 字段/空集合（p_par_unicode/p_par_empty）
- 分页/排序/数组顺序：references search（含分页参数两形态）、projects/assets 列表（顺序敏感）
- 二进制：files 四要素（状态/content-type/长度/sha256）+ 租户隔离形态
- 导出物：proposal.docx/budget.xlsx（zip 归一化比对）、proposal.md/budget.csv（逐字节）、context 导入模板 xlsx
- 写后重读：API 补种的供应商/报价/策划 PATCH 的读回（200 级活形状）

## 已知如实差异与限制（不构成对拍失败）

1. **内存模式 auth 重启即失忆**：预期差异（内存模式的声明语义），auth-lifecycle 测试如实记录对照。
2. **回放形状实体的 500 同形态**：导入 fixture 面向导入器验收，context 导入批次/planning 回放文档的字段形状不满足活读视图组装——这些探针对拍的是「错误形态两侧一致」（6 条，清单见报告 500 组）。有效形状的 200 级覆盖由 API 补种实体承担。
3. **登录响应的 personalWorkspace.backfilled 计数**：内存侧在快照时点真实回填、PG 侧登录时数据已在库无需回填——按构造不同，不比较（catalog 注明）。
4. **telemetry-summary**：YX_TELEMETRY=off 时两侧同为 503——配置语义同形态，不是存储语义证据。
5. **press/A5 试点路由**：mode-dependent（harness 不配 YX_PRESS_DIR/试点开关），两侧同样缺席。

## config.local.json 回退调查结论（验收 4）

`src/config.ts:136` 的 `process.env.DATABASE_URL || local.databaseUrl || null` 回退
**在部署形态下无泄密路径**：
1. `study-mock/server/Dockerfile` 只 COPY package.json/src/migrations/tsconfig/artwork/fonts——
   `config.local.json` 不在镜像里（逐行核对 COPY 清单）。
2. `config.local.json` 在 `.gitignore`（仓库根第 43 行 + study-mock/server/.gitignore 第 3 行）——
   不会随构建上下文进镜像层。
3. `docker-entrypoint.sh` 只播种 templates.jsonl，不生成任何 config。
4. compose 的 DATABASE_URL 是环境变量通道，优先级高于 config.local.json——
   即使镜像里存在该文件，env 已设时也不生效。

残留风险（如实记录）：本地开发机若有人手写 `config.local.json` 带 databaseUrl，
dev 后端会静默进 PG 模式——这是既有设计（本地便利），不是部署面问题；
off 验收的部署语义（开关关 = JSONL）在镜像内成立。
