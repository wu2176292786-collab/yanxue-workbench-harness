# 研学实践宝 生图后端

生图/印刷管线后端，Node 24 + TypeScript。**API 契约见 [API.md](./API.md)**——前端集成以它为准。

> **v0.3 双模式交付架构**：
> - **快速分享 share（默认，v0.2 行为不变）**：AI 生成（文字内嵌）→ 印刷裁切渲染。改字 = 重新生成 = 新费用。
> - **印刷交付 print**：无字 AI 底图 → 可选 AI 增强（一次付费 edits，默认关）→ 可选 Lanczos3 放大（print 默认开，零费用）→ **矢量文字/Logo 合成**（compose engine v2，本地 HTML/CSS → headless Chrome，PDF 内嵌真实矢量字体）→ print PDF + print PNG + preview PNG。**改字免费秒出**：`POST /api/tasks/:id/composite` 重排版，不重新生成。
> 合成引擎重建自生产验证过的旧版 compose 模板产物（`data/files/t_4771b207163a4e14a99b/`）。
> v0.3 同时修复印刷 PDF 几何缺陷：旧版 PDF 内容以 px 尺寸溢出毫米页面被裁切，现 PDF 文档以 mm 为单位精确满页。

> **phase-1 生产化**：HTTP 层迁移到 Fastify v5；任务存贮可切换到 PostgreSQL（`DATABASE_URL`）；
> 新增手机号+验证码认证（`AUTH_REQUIRED` 默认关闭）；文件存储抽象出 COS 驱动
> （腾讯 COS，自实现 XML API 签名，无 SDK 依赖）。运行时依赖仅 `fastify` + `pg` 两个。
> 未配置数据库/COS 时行为与旧版完全一致（JSONL + 本地文件），开发零门槛。

> **phase-2 任务队列（BullMQ + Redis）**：生成/套图/放大任务的执行从进程内 fire-and-forget
> 迁移到 BullMQ workers（`REDIS_URL` 配置即启用）。带来：进程重启恢复（`prepared` 任务
> 重新入队、崩溃续跑）、按队列类型的并发配置、优先级调度（`priority` 字段，大者先执行）。
> **Redis 不可达时自动回退进程内执行器——系统永远不会因为 Redis 挂了而拒绝启动**。
> 任务记录（JSONL/PG）仍是唯一真相：队列只是执行器，不存任何权威状态。

> **phase-3 内容安全审核（src/moderation/）**：腾讯云 CMS（文本+图像），自实现
> TC3-HMAC-SHA256 签名（无 SDK，与 COS 签名同一哲学）。双检查点：生成前文本审核
> （`/api/generate` `/api/edits`，拒绝返回 422 `content_policy`——不产生任务不计费）；
> 生成后图像审核（命中策略的图片**不提供下载**，`/api/files/*` 返回 403，任务记录
> `moderation: {status, labels}` 供人工复核）。**fail-open 设计**：审核服务故障时放行
> 并记录 `status: 'unknown'`——付费生成管线可用性优先，审核空窗可审计。未配置
> CMS 凭证时为 NullModerator（全放行，启动日志明确提示审核关闭）。

> **phase-4 微信小程序登录（src/auth/wechat.ts）**：`POST /api/auth/wechat-login`
> 用 wx.login() 的 code 经 jscode2session 换 openid，openid 映射用户（首次自动建档，
> migration 003：phone 可空 + wechat_openid 唯一索引），签发与手机号登录同形状的
> Bearer 会话。`WECHAT_DEV_MODE=true` 时接受 `dev-<openid>` 形式的 code 跳过真实交换，
> 本地联调零凭证——**生产严禁开启**（任何人可冒名任意 openid）。未配置凭证且非
> dev 模式时端点返回 503。已知边界：unionid 未用于身份合并；同一用户的微信账号与
> 手机号账号目前是**两个独立账号**，合并能力待做。

> **v0.2 架构变更**：本地 HTML 文字合成已**移除**。gpt-image 2.x 模型能原生渲染文字
> （含中文），文案直接内嵌进生成的图像。`POST /api/compose` 已废弃（410）。
> 改文案 = 重新生成 = 新生图费用。
> （v0.3 起 v0.2 语义收敛为 share 模式；print 模式以更高保真度复活本地合成——见上文。）

## 架构

```
用户描述 + 物料 + 风格 + textSpec(准确文案)
        │
        ▼
① prompt 组装 (src/prompt/assemble.ts)
   分段：主体+构图 → 光线+氛围 → 色板+材质 → 相机/质感
   → 技能增强 (src/router.ts)：本机设计技能蒸馏知识，
     按物料+风格+主题+prompt 关键词确定性路由
   → TYPOGRAPHY 文字块（textspec 模式）：
     逐字双引号引用 + "render exactly as written, character by character"
     + 校对指令 + 字体方向 + 大小层级 + 位置锁定（按裁切窗口推导）
     ——技术提炼自 awesome-gpt-image-2 模板库（MIT, freestylefly）
   → 避免项 + 硬规则（严格宽高比/单张成品/禁止画板化）
        │
        ▼
② AI 生图 (src/providers/)  —— 图像即成品，文字已内嵌
   openai-compat (gpt-image 2.6) | volcengine (Seedream) | mock
   付费重试策略：429/503 最多重试一次、尊重 retry-after、60s 上限；
   网络层失败永不重试（可能已计费）→ submission_unknown
        │
        ▼
③ print-render (src/print-render/, src/chrome.ts)
   纯几何操作：居中裁切+缩放到物料精确宽高比（绝不拉伸、零文字叠加）
   → 预览 PNG(1600px) + 印刷 PNG(300dpi等比,封顶8192) + 印刷 PDF(毫米页面)
   可选前置：upscaleBeforePrint 先用本地 Lanczos3 放大位图（零费用）

⊕ upscale (src/upscale/) —— 印刷级放大，独立任务 + 生成管线可选前置步骤
   纯 TypeScript Lanczos3 分离式重采样 + 流式 PNG 编码器（零新增依赖）
   8K 级输出（7680px 长边）约 5-8s，流式行处理内存与输出尺寸解耦
   POST /api/upscale 支持 taskId 来源与 multipart 上传两种模式
```

### 文字三模式（textMode）× 交付双模式（deliveryMode，v0.3）

share 模式（默认）的 textMode 三态：

- **textspec**：请求带 `textSpec` —— 准确文案逐字内嵌，prompt 含校对指令
- **model-compose**：手举牌/朋友圈海报无 textSpec —— 模型按主题自创一句 4-12 字标语
- **textless**：其余物料无 textSpec —— 纯画面无文字

print 模式（`deliveryMode: 'print'`）恒为 textless——文案不进生图 prompt，由 `src/compose/` 矢量合成层承担：布局重建自旧版生产模板（stack 竖版分层 / center 横版居中 / badge 胸牌三版式，安全区坐标、字级比例、字体方向按风格推导），Chrome print-to-pdf 嵌入矢量字体（pdffonts 可验证），改字走 `POST /api/tasks/:id/composite` 部分更新，纯本地零费用。合成产物覆写 preview/print 产物原位（`composite.version` 供前端缓存破除）；清空全部文案回退为无字 print-render 产物。

### 宽高比现实（重要）

gpt-image 2.x 只有三种画布：1536×1024 / 1024×1536 / 1024×1024。物料精确比例靠
**居中裁切**达成。文字位置锁定区域（prompt 里的 Position lock）按同一裁切窗口从
物料 safeZone 推导——模型若遵守，文字必然幸存。极端比例的代价：4:1 条幅在 3:2 画布上
只有中间 37.5% 高度带幸存（有效约 1536×384px）。这是内嵌文字路线的固有约束。
画布选择是 provider 与组装器共享的唯一真相（`gptImageCanvas()` in
src/providers/effectmode.ts）——改一处必须改另一处的时代已被函数共享终结。

### 任务队列架构（src/tasks/runner.ts + bullmq-executor.ts）

```
创建路径（app.ts routes → engine.ts / upscale/engine.ts）
   · 校验 + prompt 组装 + 任务记录写入 store（含 task.exec 完整执行载荷）
   · 二进制输入落盘（参考图指针 / inpaint-mask.png / 上传暂存）
   · executor.schedule(taskId) —— 队列里只有 taskId，没有任务数据
        │
        ▼
执行器（二选一，启动时自动探测）
   BullmqExecutor   —— REDIS_URL 可达时：三条队列 generation / ref-generation / upscale
                      worker 并发即并发上限（ref-generation=3 就是参考图提交 ≤3 的硬顶）
                      jobId = taskId：重复调度天然去重；stalled 任务自动重投递
   InProcessExecutor —— Redis 不可达/未配置时：同语义的进程内优先级 FIFO，
                      重启恢复只剩 sweep 重排队，无跨进程作业存活
        │
        ▼
executeTask（runner.ts，唯一执行实现，两种执行器共用）
   · 一切从 store 重建：读了 task.exec 再从 FILES_DIR 水合二进制输入
   · 崩溃安全状态机（计费诚实的核心）：
       prepared                → 从头执行（从未花钱）
       submitting + 磁盘无图   → submission_unknown，永不自动重提交
       submitting + 磁盘有图   → 跳过付费提交，只补完印刷渲染（零新增费用）
   · 终态任务被重复投递时是 no-op
```

**优先级**：任务可携带 `priority` 整数字段（-999..999，默认 0），大者先执行，同值 FIFO。
注意 BullMQ v6 原生语义相反（小值优先且 0=未设优先），executor 内部做了 1000−p 的符号反转映射，
两种执行器对外语义一致。语义边界如实说明：优先级只作用于**已在队列中等待**的任务——
worker 空闲时新任务立即被取走，不存在"等一等看有没有更急的"逻辑。

**启动 sweep（重启对账）**：每次 boot 在执行器就绪后扫描非终态任务——`prepared` 重新入队；
`submitting` 按磁盘有无生成图分别走续跑/孤儿标记。Redis 里幸存的 job 因 jobId=taskId 不会重复执行。

**开发/测试用 Redis**：本机 Docker 一键 `docker run -d --name yanxue-redis-test -p 6379:6379 redis:7-alpine`；
测试自动探测 127.0.0.1:6379（`YX_TEST_REDIS_URL` 可覆盖），不可达时 BullMQ 集成测试自动 skip、
进程内执行器测试不依赖 Redis。无需常驻服务——测试容器随时可删。

### 套图管线（KV 一键套图，src/suites/）

```
已完成的 KV 设计稿（普通生成任务）
        │
        ▼
POST /api/suites ── 父记录（suites.jsonl / suites 表，纯簿记）
        │  fan-out：每个物料 = 一个普通生成任务，但
        │   · 携带 KV 位图为参考图（referenceImages）
        │   · prompt 走套图模式组装（assemble.ts suite 分支）：
        │       风格锁定 —— 参考图是唯一的色彩/质感/笔触权威
        │       （此时不再注入风格色板 hex 与模板场景描写，避免与参考图打架）
        │       重新构图 —— 每种物料一段格式指令（4:1 条幅横展全景 /
        │       2:5 易拉宝纵向分层 / 队徽式居中徽标…），显式声明
        │       "参考图是风格指南和母题库，绝不是版式蓝图"
        │       文字禁令 —— 禁止照抄参考图中的既有文字；
        │       本物料的文字只来自 textSpec（若有）
        │   · 子任务带 suiteId 回链，KV 的 textSpec 不会自动继承
        │     （套图文案是显式决策，suite.textSpec 才会全物料统一内嵌）
        ▼
provider /images/edits（multipart，image[] 参考图 + 文本字段）
   · 进程级信号量 3 并发覆盖所有参考图提交；排队任务停 prepared 可取消
   · 每个子任务独立计费、独立成败；失败隔离，可单独重试
     （POST /api/suites/:id/materials/:mid/retry，旧任务 superseded 保留）
        ▼
GET /api/suites/:id —— 实时聚合：overall = running | succeeded | partial | failed
```

### 技能知识路由（src/router.ts + server/skill-knowledge/）

本机安装的设计技能（design-style-library 风格库、yingzao 营造、stem-illustration、
blcaptain-style-skill、banner-design、format-skill）以及 awesome-gpt-image-2 提示词工艺
被手工蒸馏成 `server/skill-knowledge/*.json` 紧凑知识文件（每个 <2KB）。
路由是纯确定性规则，零 LLM 调用：

- 物料精确匹配 +3 / 风格关键词 +2 / 主题命中 +1 / prompt 关键词每个 +1（封顶 3）
- 主题/风格类知识阈值 1 分、最多选 2 个；物料精修类（横幅艺术指导/印刷规格/社交卡/提示词工艺）阈值 2 分、最多追加 2 个
- 命中结果写入 `task.request.routing`（含中文命中原因），日志记录路由摘要；
  可用 `POST /api/router/preview` 免费预览路由决策与完整组装 prompt
- 知识的 typographyHint 在有文字的模式下注入文字块，指导内嵌字体方向

### 提示词工艺来源与署名

in-image 文字渲染技术（逐字引用、校对指令、硬编码文案、层级克制、防乱码禁令）
提炼自 GitHub 项目 [freestylefly/awesome-gpt-image-2](https://github.com/freestylefly/awesome-gpt-image-2)
（docs/templates.md，案例 153/355/431/459/506）。该项目为 **MIT License**
（Copyright (c) 2026 freestylefly）——二次分发需保留其版权声明；本项目以知识蒸馏
（方法性提炼，非逐字复制模板）方式使用，见 `skill-knowledge/gpt-image-prompt-craft.json`。

```
src/
  index.ts            启动入口：驱动选择 + 迁移执行 + Fastify listen
  app.ts              Fastify 应用：全部路由、错误形状、auth preHandler、文件服务
  config.ts           配置解析：env > config.local.json > 默认值
  materials.ts        印刷真相表（毫米尺寸/出血/安全区/dpi），id 与前端对齐
  chrome.ts           headless Chrome 光栅化（PNG/PDF）
  retry.ts            付费重试策略 + 错误 → nextStep 闭集分类
  prompt/assemble.ts  分段组装 + 文字块构建 + 裁切窗口区域推导 + 风格片段库
  router.ts           技能知识确定性路由（物料/风格/主题/关键词计分）
  providers/          volcengine / openai-compat / mock + effectMode 尺寸计划 + 画布共享真相
  print-render/       印刷裁切渲染（cover-fit 居中裁切 → preview/print PNG + print PDF）
  compose/            矢量文字合成引擎 v2（print 模式）：HTML/CSS 排版重建自生产模板、mergeTextSpec 部分更新、共享合成编排
  upscale/            印刷级放大：PNG 编解码(纯TS)、Lanczos3 重采样、multipart 解析、任务编排
  tasks/store.ts      TaskStore 异步接口 + JSONL 实现（本地回退）
  tasks/pg-store.ts   PostgreSQL 任务存贮（同契约，逐任务互斥保证 patch/log 顺序）
  tasks/engine.ts     生成任务创建编排：组装、记录写入、二进制输入落盘、调度
  tasks/runner.ts     执行核心（唯一实现）：store 驱动状态机 + 崩溃续跑 + 进程内执行器回退 + sweep
  tasks/bullmq-executor.ts  BullMQ 执行器：三队列（generation/ref-generation/upscale）、jobId 去重、stalled 重投递
  db/pool.ts          pg 连接池 + 迁移 runner（forward-only，schema_migrations 记账）
  auth/store.ts       AuthStore 接口 + PG/内存双实现（用户/会话/验证码）
  auth/service.ts     验证码签发（哈希入库/10min/一次性/每分钟限一）、登录、会话解析
  auth/sms.ts         SmsSender 接口：LogSmsSender（默认）+ TencentSmsSender（配置桩）
  moderation/         内容安全：ContentModerator 接口 + 腾讯 CMS（自实现 TC3 签名）+ Null/Mock；fail-open 策略
  storage/index.ts    StorageDriver 接口：local + 腾讯 COS（自实现 HMAC-SHA1 签名）
migrations/           forward-only SQL 迁移（001_initial.sql：tasks/users/sessions/works/verification_codes）
prompt-templates/     8 个物料的 prompt 模板（{topic} 占位 + 风格变体 + typographyLayout）
skill-knowledge/      11 个蒸馏技能知识文件（路由信号 + prompt 片段 + 印刷备注）
scripts/e2e-mock.mjs      端到端验证（无需任何 key）
scripts/e2e-phase1.mjs    生产流程端到端（真 PG + AUTH_REQUIRED=true + 登录闭环）
test/                 node:test 单元测试（PG 测试由 YX_TEST_DATABASE_URL 门控）
data/                 运行时产物（tasks.jsonl + files/），gitignore
```

## 运行

```bash
npm install        # 首次（registry 慢就加 --registry=https://registry.npmmirror.com）
npm start          # tsx 直接跑，监听 127.0.0.1:8790
npm run dev        # watch 模式
npm test           # 单元测试（retry 策略 / prompt 组装 / 任务存贮 / 错误分类，50 个）
npm run e2e        # 端到端：mock 全管线 + 失败契约 + compose-410 契约验证
npm run build      # tsc 编译到 dist/；npm run start:prod 跑编译产物
```

依赖：macOS 上的 Google Chrome（mock 渲染 + print-render 用）。路径自动探测，或设 `CHROME_PATH`。

## 接入 mlai 聚合网关（当前生产配置，gpt-image 2.6）

`server/config.local.json`（已 gitignore）：

```json
{
  "defaultProvider": "openai-compat",
  "openaiCompat": {
    "apiKey": "your-key",
    "baseUrl": "https://www.mlai.online/v1",
    "model": "gpt-image-2.6-flare",
    "models": {
      "fast": "gpt-image-2.6-flare",
      "balanced": "gpt-image-2.6-flare",
      "quality": "gpt-image-2.6-sunburst"
    }
  }
}
```

gpt-image 2.6 生图常需 2-5 分钟——客户端超时已放宽到 300s；UI 轮询文案应如实传达等待时长。

## 接入火山方舟 Seedream（备选中文生图）

1. 到火山引擎控制台开通「方舟 Ark」，创建 API Key，并开通 Seedream 图像模型
   （默认 model id `seedream-4-5-251128`，按你账号里实际接入点改）。
2. 配置（优先级 env > config.local.json）：
   ```bash
   export ARK_API_KEY=your-key
   ```
   或在 `server/config.local.json` 加 `volcengine` 块并把 `defaultProvider` 改为 `volcengine`。
3. 验证：`curl http://127.0.0.1:8790/api/health` 里 `volcengine.configured` 应为 `true`。
   Seedream 支持任意宽高比请求，条幅类物料的有效分辨率显著好于 gpt-image 的固定画布——
   但它不是 gpt-image 2.x，中文文字渲染能力需实测验证后再承担 textspec 任务。

## 全部配置键

| 键（env / config.local.json 路径） | 默认 | 说明 |
|---|---|---|
| `PORT` / `port` | 8790 | 监听端口 |
| `HOST` / `host` | 127.0.0.1 | 监听地址；云上 nginx 反代时设 `0.0.0.0` |
| `CORS_ORIGIN` / `corsOrigin` | false（关闭） | CORS 来源；开发走 vite proxy 不需要。`'true'`=`*` |
| `DEFAULT_PROVIDER` / `defaultProvider` | null | 默认 provider：volcengine/openai-compat/mock |
| `DATABASE_URL` / `databaseUrl` | null | PostgreSQL 连接串。**缺省回退 JSONL 任务存贮 + 内存 auth**（启动有警告；auth 数据重启即失） |
| `AUTH_REQUIRED` / `auth.required` | false | 为 true 时 generate/tasks 端点要求 Bearer 会话 |
| `AUTH_DEV_MODE` / `auth.devMode` | false | 为 true 时 send-code 响应带 `devCode` 明文验证码（联调用，生产严禁） |
| `AUTH_SESSION_DAYS` / `auth.sessionDays` | 30 | 会话有效期（天） |
| `SMS_PROVIDER` / `sms.provider` | log | `log`（写服务器日志）或 `tencent`（未配齐时发送即报错，不会静默丢码） |
| `TENCENT_SMS_SECRET_ID` / `sms.tencent.secretId` | null | 腾讯短信凭证（real wiring 待凭证到位） |
| `TENCENT_SMS_SECRET_KEY` / `sms.tencent.secretKey` | null | 同上 |
| `TENCENT_SMS_APP_ID` / `sms.tencent.appId` | null | 同上 |
| `TENCENT_SMS_SIGN` / `sms.tencent.sign` | null | 短信签名 |
| `TENCENT_SMS_TEMPLATE_ID` / `sms.tencent.templateId` | null | 模板 id |
| `COS_SECRET_ID` / `cos.secretId` | null | 腾讯 COS 凭证（四件套缺任一即回退 local 存储） |
| `COS_SECRET_KEY` / `cos.secretKey` | null | 同上 |
| `COS_BUCKET` / `cos.bucket` | null | 桶名（如 `yanxue-1300000000`） |
| `COS_REGION` / `cos.region` | null | 地域（如 `ap-guangzhou`） |
| `COS_PREFIX` / `cos.prefix` | '' | 对象键前缀 |
| `ARK_API_KEY` / `volcengine.apiKey` | null | 火山方舟密钥 |
| `ARK_BASE_URL` / `volcengine.baseUrl` | 官方端点 | 方舟 base URL |
| `ARK_MODEL` / `volcengine.model` | seedream-4-5-251128 | 图像模型 id |
| `OPENAI_COMPAT_API_KEY` / `openaiCompat.apiKey` | null | OpenAI 兼容端点密钥（OPENAI_API_KEY 也被认） |
| `OPENAI_COMPAT_BASE_URL` / `openaiCompat.baseUrl` | api.openai.com/v1 | 兼容端点 |
| `OPENAI_COMPAT_MODEL` / `openaiCompat.model` | gpt-image-1 | 模型 id（fast/balanced/quality 可用 openaiCompat.models 分别覆盖） |
| `CHROME_PATH` / `chromePath` | 自动探测 | Chrome 可执行文件路径 |
| `YX_DATA_DIR` / — | server/data | 数据目录（测试用） |
| `YX_TEST_DATABASE_URL` / — | null | 测试用 PG 连接串；设置后启用 PG 存贮/迁移测试（68 → 80 个） |
| `UPSCALE_METHOD` / `upscale.method` | lanczos | 放大方法（当前仅 lanczos；diffusion-tiles 为已否决设计，见下文） |
| `UPSCALE_CONCURRENCY` / `upscale.concurrency` | 1 | 进程内并行放大任务数（重采样吃满 CPU，多余排队） |
| `UPSCALE_MAX_PIXELS` / `upscale.maxPixels` | 67000000 | 放大输出像素上限（超出按比例缩回并记录日志） |
| `UPSCALE_MAX_LONG_EDGE` / `upscale.maxLongEdge` | 16384 | 放大输出长边像素上限 |
| `UPSCALE_BEFORE_PRINT` / `upscale.beforePrint` | false | generate 管线 upscaleBeforePrint 的全局默认值 |
| `REDIS_URL` / `redis.url` | null | BullMQ 任务队列的 Redis 连接串。**缺省或不可达 → 进程内执行器回退**（功能完整，重启恢复降级） |
| `QUEUE_REDIS_DISABLED` / `redis.enabled` | 不禁用 | env 设为 true（或 config `redis.enabled=false`）时即使配了 REDIS_URL 也强制进程内执行器（排障用） |
| `QUEUE_GENERATION_CONCURRENCY` / `queue.generationConcurrency` | 5 | BullMQ 普通生成队列 worker 并发 |
| `QUEUE_REF_GENERATION_CONCURRENCY` / `queue.refGenerationConcurrency` | 3 | 参考图（edit）提交队列 worker 并发——即原进程内信号量 ≤3 上限 |
| `YX_TEST_REDIS_URL` / — | redis://127.0.0.1:6379 | BullMQ 集成测试的 Redis；不可达时相关测试自动 skip |
| `CMS_SECRET_ID` / `cms.secretId` | null | 腾讯云内容安全（CMS）凭证；缺任一 → NullModerator 全放行（启动有警告） |
| `CMS_SECRET_KEY` / `cms.secretKey` | null | 同上 |
| `CMS_REGION` / `cms.region` | ap-guangzhou | CMS 服务地域 |
| `WECHAT_APPID` / `wechat.appid` | null | 微信小程序 appid；与 secret 缺任一且非 dev 模式 → wechat-login 端点 503 |
| `WECHAT_SECRET` / `wechat.secret` | null | 微信小程序 appsecret（仅服务端持有，绝不回显） |
| `WECHAT_DEV_MODE` / `wechat.devMode` | false | true 时 `dev-<openid>` 形式的 code 跳过 jscode2session（本地联调用，生产严禁） |

密钥永不回显：所有 API 只报告 configured 布尔。

## PostgreSQL 与迁移

`server/migrations/` 下是 forward-only SQL 迁移，启动时自动按文件名序执行未应用的
（`schema_migrations` 表记账，每个文件一个事务）。无需手工操作——首次设置
`DATABASE_URL` 并启动即完成建表。表：`tasks`（任务镜像+jsonb 全文）、`users`、
`sessions`、`works`（作品库预留）、`verification_codes`（只存哈希）。

回滚策略：没有 down 迁移。schema 演进走 expand-and-contract，撤销变更写新的 forward 迁移。

## 云部署清单（腾讯云）

```bash
# 1. PostgreSQL（自建或云数据库），建好库后：
export DATABASE_URL='postgres://DBUSER:DBPASS@DBHOST:5432/yanxue'
# 2. 反向代理（nginx）背后监听所有网卡：
export HOST=0.0.0.0
# 3. 认证（灰度期可先 false 观察，稳定后打开）：
export AUTH_REQUIRED=true
# 4. 短信（凭证到位后）：
export SMS_PROVIDER=tencent
export TENCENT_SMS_SECRET_ID=... TENCENT_SMS_SECRET_KEY=...
export TENCENT_SMS_APP_ID=... TENCENT_SMS_SIGN=... TENCENT_SMS_TEMPLATE_ID=...
# 5. COS 文件存储（可选，不配则本地磁盘）：
export COS_SECRET_ID=... COS_SECRET_KEY=... COS_BUCKET=... COS_REGION=...
# 注意：AUTH_DEV_MODE 绝不能为 true（devCode 会泄露验证码）
```

生产验证：`DATABASE_URL=... node scripts/e2e-phase1.mjs` 全流程绿。

## 印刷级放大（upscale）的设计决策与如实边界

**目标**：gpt-image 画布最大 1536px，而印刷交付需要 8K 级像素（4m 条幅 @300dpi 理想需
47k px——物理上任何方案都达不到，竞品的"8K"同样是折中：7680px/4000mm ≈ 49dpi 等效，
对半米外观看的喷绘条幅是行业惯例的可用精度）。

**为什么没有走扩散模型放大**（2026-11-27 实测探针证据，花费一次 low quality edit 调用）：

- mlai 网关无 upscale 端点（`/upscale`、`/images/upscale` 等均 404），模型清单只有
  gpt-image 2.x 系列
- `/images/edits` 实测：输入 256×256 + "upscale and enhance" prompt，输出 1254×1254
  （约 4.9MP，远低于 8K 所需）。**更致命的是输出不是忠实增强而是重新生成**——构图变了
  （树木位置移动、天空颜色改变）。本产品的文字是逐字内嵌进图像的，扩散重绘必然改写文字，
  这是产品级否决项，与成本无关
- 瓦片式扩散放大的成本/延迟也不可行：8K 输出需 10-40 个付费 tile（每个 2-4 分钟、
  约 2058 output tokens 计费），总计 30-90 分钟 + 可观费用 + tile 间接缝风险

**实现的方案**：纯 TypeScript 分离式 Lanczos3 重采样（缩放感知核宽，缩小即是正确的
抗锯齿滤波）+ 流式 PNG 编码（自适应行滤波，行级 deflate→IDAT 管道，输出位图从不整体
驻留内存）。JPEG 输入经 headless Chrome 原尺寸栅格化转 PNG（像素无损移交，与
print-render 同一依赖）。**零新增 npm 依赖**——与本项目自实现 COS 签名同一哲学。

**如实质量边界**：

- Lanczos3 是印刷插值的参考级算法：边缘对比度保持远优于 bilinear/bicubic，硬边（文字、
  logo、色块）在 4-8K 输出下干净无锯齿——但它**不创造细节**。源图模糊的区域放大后依然
  柔和，只是不出现方块像素。这与竞品"AI 放大"的差距如实存在：他们不改写文字的说法
  无法证实（ diffusion 放大对文字的风险同上），而本方案对文字**绝对安全**
- 水彩/插画类柔和内容（研学物料主流风格）插值损失最小；写实摄影类内容的细节再生
  需求超出本方案能力，如实告知
- 印刷渲染链路顺带修复：print-render 的 render HTML 支持以相对路径引用位图
  （`imageHref`），8K 级放大图不再以 base64 data-URI 内嵌（避免数百 MB 的 HTML）

## 如何添加一个 provider

1. 在 `src/providers/` 新建类，实现 `ImageProvider` 接口（`id` / `configured()` / `render(req)`）。
2. `render()` 内：付费 POST 走 `fetchImageGenerationWithResponseRetry`；
   fetch 抛错必须包成 `ProviderError(..., { networkFailure: true })`（这决定 submission_unknown 语义）；
   HTTP 错误带 `status`。
3. 在 `src/providers/index.ts` 的 providers 数组注册；在 `config.ts` / `providerStatus()` 加配置项。

## 已知边界（如实说明）

- **文字错字风险非零**：gpt-image 2.x 渲染中文大体可靠但非完美，prompt 校对指令降低而不能
  消灭风险。成品必须人工核对；改字/错字 = 重新生成 = 新费用。文案越短越稳。
- **条幅类有效分辨率受限**：gpt-image 固定画布 + 居中裁切，4:1 条幅有效约 1536×384px，
  对远距离观看的条幅场景通常可接受，但远弱于旧管线的任意尺寸合成。需要更高精度时
  考虑 Seedream（任意宽高比）——前提是实测其文字渲染。
- 印刷 PNG 长边封顶 8192px；**印刷交付物以 print.pdf 为准**（物理毫米页面）。
- JSONL 存贮无 compaction，任务量极大时需轮换（接口已隔离，换 SQLite 不动上层）。
- mock 产物是确定性抽象美术（哈希种子 → 渐变/几何 + 真实文字渲染），用于跑通管线，不代表 AI 质量。
- 文字位置锁定依赖模型遵守 prompt——若模型把文字画出锁定区，裁切可能切字。防错组合：
  位置锁定 + "Nothing may cross outside this zone" + 安静背景指令。偶有发生需重新生成。
