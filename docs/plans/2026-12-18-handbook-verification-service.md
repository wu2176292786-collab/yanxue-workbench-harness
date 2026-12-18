# 手册核验端到端开通：隔离渲染签名服务 —— 多智能体协同开发计划

> 日期：2026-12-18 ｜ 状态：**已锁定·WP0–WP4 已实现（WP5/WP6 生产部署待低峰窗口）** ｜ 执笔：Devin 会话（诊断 + 计划）
> 读者：**并行工作的多个智能体会话**。第 1–4 章是共识上下文，第 5 章是不可协商的契约，第 6–8 章是分工与纪律。**动手前必读第 8 章协同纪律。**

---

## 1. 前因后果：为什么有这个计划

### 1.1 用户撞到的故障

2026-12-18，用户写完手册章节后按流程生成学生手册 Word/PDF，系统报错：

> 「本工作台尚未开通手册文件核验，请联系管理员」

文件未生成、未登记，两条流程阻断（「学生手册还没有登记当前版本的文件」「教师带队手册还没有登记当前版本的文件」）无法解除。

### 1.2 这不是 bug，是一半建成的安全机制

手册「登记」不是普通上传。设计（commit `60aa93d`，2026-12-12，文档见 `plugins/study-manual/stored-handbook.md`）要求文件走**密码学来源核验链**：

```
实例渲染手册 → 用实例专属 Ed25519 私钥签名 → 上传后端
后端用「按租户+实例钉住的公钥注册表」验签 + 核对 sha256 摘要/文件魔数/版本号
全部通过才允许登记
```

目的：保证分发出去的手册文件**字节级等于某个已核对策划版本的确定性渲染产物**——登记后任何人都不能狸猫换太子。

### 1.3 为什么报错——密钥基础设施从未建过

设计文档自己写了实话：「未覆盖……**生产密钥发放**或持久卷接线。**没有执行部署**」。2026-12-18 生产实测：

| 环节 | 状态 | 证据 |
|---|---|---|
| 后端验签路由 `handbook-files.ts` | ✅ 代码已部署 | 容器 `yx-cloud-study-backend-1` 内有 `/app/src/planning/handbook-files.ts` |
| 后端公钥注册表 `YX_HANDBOOK_PUBLIC_KEYS_FILE` | ❌ 未配置 | 容器 env 无此变量；缺它则 `disabled()` fail-closed 拒一切登记 |
| 后端文件仓 `YX_HANDBOOK_STORE_DIR` | ❌ 未配置 | 同上，env 无任何 HANDBOOK 变量 |
| 实例私钥 `YX_HANDBOOK_PRIVATE_KEY_FILE` | ❌ 无签发机制 | 全仓库仅测试与文档引用；spawner 无任何钥匙签发代码 |
| 报错文案 | ✅ 按设计工作 | `stored-source.ts` 在缺钥匙时抛的正是这句话 |

**根因一句话**：核验链两端（渲染侧私钥、后端公钥注册表+文件仓）的**生产发放机制**在设计阶段被刻意留白，之后无人补建。这是本项目第三例「git 有设计/代码、生产零配置」的分叉遗留（前两例：transport 路线查询、PPT 壳图标——见 OPS-HANDOVER 第 17 章）。

### 1.4 为什么不能简单糊弄——隔离是硬性要求

设计文档信任边界原文：

> 只允许渲染服务读取（私钥）。不得放进浏览器、模型、公共工作目录、日志或镜像。**若同进程通用命令工具可读取私钥，不能上线，须隔离签名与渲染服务。**

实例容器里住着有命令执行能力的 Agent——把私钥塞进实例 env 或文件，等于签名机制形同虚设（Agent 可签任意字节冒充核验产物）。**所以唯一正确路径是把渲染+签名整体搬进一个 Agent 够不着的隔离服务。** 这也正是本计划的核心。

---

## 2. 现状盘点：有什么、缺什么（全部为 2026-12-18 实测事实）

### 2.1 已存在、可直接复用的资产

1. **完整渲染管线代码**（`plugins/study-manual/src/stored-office.ts` + `stored-source.ts`）：
   `storedSource()` 从后端 `/render` 视图拉取已核对章节 → `buildSimpleOfficeSpec` 组版 → python-docx 渲染 DOCX → LibreOffice 转 PDF → 中文嵌入字体核验（`inspectPdfFonts` 检查 `hasCjkText/hasCjkFont`）→ `publish()` 签名上传 + 回读字节比对。学生六章/教师六章映射、封面只用受信主题/受众/版本，逻辑完整测试齐全。
2. **后端验签+入库代码**（`study-mock/server/src/planning/handbook-files.ts`）：编辑号格式 `v{version}-r{revision}-{hash32}`、文件名内嵌 sha256 摘要、内容魔数校验（`%PDF-`/`PK\x03\x04`）、409 版本过期拒绝、`wx` 禁覆盖写入、`0600` 权限。已部署。
3. **后端登记/审核/门禁联动**：手册质量门读登记记录阻断流程，登记失败可复用已验证链接重试——这部分与文件核验解耦，不动。
4. **租户凭据体系**（`services/spawner/src/tenant-token.ts`）：HS256 JWT，claims 携带 `sub`(租户)+`inst`(实例)+`scope`，签发密钥只存在 spawner 与研学后端；实例内落 `/data/tenant/token`（0400，固定契约路径），在线续签+指数退避重试已上线（commit `9c9d1be`）。**签名服务可以复用同一套 JWT 做调用方身份认证，零新增凭据体系。**
5. **网络拓扑**：实测实例、spawner、研学后端**同在 `yx-tenant-net`**——实例可直连平台内网服务（`YX_STUDY_API_BASE` 就是这么用的）。新服务挂这张网即可被实例调用，无需 spawner 桥。
6. **实例内办公渲染工具链**：python3 + `/opt/harness/.tools/office-venv`（`YX_MANUAL_PYTHON` 已指向），python-docx 等依赖的封装 `OfficeRuntime` 接口现成。
7. **离线验收脚本**：`scripts/verify-study-handbook-local.mjs`——本机起临时密钥与项目，真实生成六份文件走完全链。是集成测试的现成骨架。
8. **LibreOffice 配方**：并行会话的 `yx-pptx-render` 容器（debian:trixie-slim + `libreoffice-impress-nogui` + `fonts-noto-cjk`）验证了腾讯云镜像源装 LibreOffice 可行。**注意：手册 DOCX→PDF 需要的是 Writer 组件，不是 Impress，包名要用 `libreoffice-writer-nogui` 或 `libreoffice-core-nogui`+writer——实现时验证。**

### 2.2 缺失、本计划要建的

| 缺口 | 说明 |
|---|---|
| 隔离渲染签名服务本体 | 全新服务 `services/handbook-render`，见第 3 章 |
| 私钥生命周期管理 | 按 (租户, 实例) 生成/持久化/吊销；实例销毁联动 |
| 公钥注册表的分发 | 服务写出 → 后端只读挂载；当前是手写静态文件的设计，要自动化 |
| 后端三个 env + 两个卷 | `YX_HANDBOOK_PUBLIC_KEYS_FILE`、`YX_HANDBOOK_STORE_DIR`、JWT 验签所需配置；store 卷、registry 卷 |
| spawner 注入服务地址 | 实例需要知道渲染服务在哪 |
| 插件改远程调用 | study-manual、study-deck-studio 的本地渲染+签名替换为服务调用 |
| 禁传黑名单补强 | `YX_HANDBOOK_PRIVATE_KEY_FILE` 加进实例 entrypoint 的 FORBIDDEN 列表，防御性 |

### 2.3 明确不做（范围边界）

- 不改核验密码学设计本身（Ed25519、签名载荷格式、文件名内嵌摘要——都保持原样，那是审过的设计）
- 不改手册章节内容生成流程（章节怎么写、怎么确认是上游策划的事）
- 不做跨实例网关登录/浏览器直接下载改造（设计文档明示未覆盖，另案）
- 不碰 `yx-pptx-render`——那是并行会话的 PPT 基础设施，我们只能借鉴配方不能接管
- PPTX 手册渲染（deck-studio 的幻灯片）不走本链路，本期只做 DOCX/PDF

---

## 3. 总体架构

### 3.1 信任边界图

```
┌─ 实例容器（Agent 栖息，不可信）────────────────────────┐
│  study-manual 插件                                      │
│    │  POST /render {projectId,audience,版本,format}     │
│    │  Authorization: Bearer <租户JWT>                   │
└────┼───────────────────────────────────────────────────┘
     │ yx-tenant-net（平台内网，不暴露公网）
     ▼
┌─ yx-handbook-render（隔离服务，唯一持钥者）─────────────┐
│  1. 验 JWT（HS256，与后端同一密钥）→ 取 sub/inst         │
│  2. 拿 JWT 转发后端拉 /render 已核对章节数据             │
│  3. 确定性渲染 DOCX/PDF（python-docx + LibreOffice）    │
│  4. 取/生成 (sub,inst) 的 Ed25519 私钥签名              │
│  5. 上传后端（签名头）→ 回读下载字节比对                 │
│  6. 返回 {fileName, edition, digest, format}            │
│                                                         │
│  卷 handbook-keys（0700，私钥永不离开此容器）            │
│  卷 handbook-registry ──写──▶ 公钥注册表 JSON            │
└────┼───────────────────────────────────────────────────┘
     │ 上传/回读都走后端既有路由
     ▼
┌─ yx-cloud-study-backend（验签+入库）────────────────────┐
│  YX_HANDBOOK_PUBLIC_KEYS_FILE ──只读挂载 registry 卷     │
│  YX_HANDBOOK_STORE_DIR ──独立私有卷 handbook-store       │
│  验签 → 摘要/魔数/版本三核对 → wx 禁覆盖落盘 0600        │
└─────────────────────────────────────────────────────────┘
```

### 3.2 关键设计决策与理由（评审点，定了就不要再翻）

**D1：渲染和签名一起搬，不是只搬签名。**
只搬签名的话，实例把渲染好的字节发给签名服务——服务无法知道这些字节是不是真的来自已核对数据，签名就失去意义。整体搬入后，**服务自己拉数据、自己渲染、只签自己产出的字节**。Agent 即使偷到令牌直接调服务，最坏结果也只是渲染出合法手册——没有伪造能力。这是满足「须隔离签名与渲染服务」的唯一干净解释。

**D2：调用方认证复用租户 JWT，不新建凭据体系。**
实例已有 `/data/tenant/token`（sub+inst+scope）。服务验签用与后端相同的 `YX_TENANT_TOKEN_SECRET`（该密钥本就只存在平台侧服务，实例禁传黑名单已含）。服务拉取 `/render` 数据和上传文件时**原样转发同一个 JWT**——后端现有的 sub/inst 校验链不需要任何改动。

**D3：签名载荷里的 `hash(authorization)` 绑定不需要额外处理令牌轮换。**
验签只发生在上传那一刻，用同一个请求里的令牌——它防的是签名跨令牌重放，不是长期身份。令牌续期不影响已入库文件（下载路径不验签）。**注意：因此渲染服务必须用「同一次请求的令牌」完成拉数据+上传两步，不能混用缓存令牌。**

**D4：密钥惰性生成、随实例 ID 稳定存续。**
实例 ID（`inst_xxx`）跨重建稳定（重建换容器不换行）。首次渲染时为 (sub,inst) 生成密钥对，私钥存 `handbook-keys` 卷、公钥并入注册表。实例重建不需要换钥；实例**销毁**（用户删除/回收）时由 spawner 钩子通知服务吊销——进吊销列表，注册表移除，已入库文件不受影响（验签只在入库时）。

**D5：注册表分发用共享卷，不加新 API。**
服务原子写（tmp+rename）注册表 JSON 到 `handbook-registry` 卷；后端只读挂载同卷，`YX_HANDBOOK_PUBLIC_KEYS_FILE` 指向固定路径。文件格式严格保持设计文档契约（见 5.3）——后端代码一行不用改。这比加内部管理 API 少一个攻击面。

**D6：服务单容器单副本，跟平台其他服务一致。**
手册渲染是低频操作（每项目每版本几次），单容器足够。渲染串行队列+并发上限 2（LibreOffice 内存吃紧，参照 photo-deck 并发导出排队实测教训）。后续量上来再议。

### 3.3 数据流时序（一次手册制作）

```
Agent(实例内)                渲染服务                研学后端
   │ ①POST /render Bearer JWT    │                      │
   │────────────────────────────▶│                      │
   │                             │ ②验JWT→sub/inst      │
   │                             │ ③GET handbooks/:aud/render (转发JWT)
   │                             │─────────────────────▶│
   │                             │◀─────已核对章节+版本──│
   │                             │ ④渲染DOCX/PDF+字体核验 │
   │                             │ ⑤取/生成私钥→签名     │
   │                             │ ⑥POST files/:edition/:digest (转发JWT+签名头)
   │                             │─────────────────────▶│ 验签+三核对→落盘
   │                             │◀──────────── 200 ────│
   │                             │ ⑦GET 同名文件回读      │
   │                             │─────────────────────▶│
   │                             │◀────────字节─────────│ sha256比对
   │ ◀──⑧{fileName,edition,digest,url}──│               │
   │ ⑨Agent 走既有登记流程记录 artifact                    │
```

任何一步失败：整体报错，**不产生半成品登记**。版本 409（策划已更新）要原样透传给 Agent，文案引导重新制作。

---

## 4. 安全模型自检（写进计划是为了让评审者不用重推一遍）

| 威胁 | 缓解 |
|---|---|
| Agent 读私钥签任意字节 | 私钥只在渲染服务容器卷里；实例黑名单禁传；服务从不接受调用方提供的待签字节 |
| Agent 偷令牌直接调渲染服务 | 只能产出合法手册；服务拉数据用后端校验过的 JWT，越权项目访问被后端 404/403 挡住 |
| 签名跨会话重放 | 载荷绑定 `hash(authorization)`；上传即验，不存档复用 |
| 登记后文件被替换 | 后端 `wx` 禁覆盖 + 文件名内嵌 sha256 + 0600；下载再核验在读取侧 |
| 渲染服务本身被攻破 | 爆炸半径=手册签名能力；不含用户数据仓；密钥可全部吊销重建（注册表重写+实例重渲染） |
| 注册表卷被篡改 | 卷只读挂进后端；写入仅渲染服务；后端每次请求现读文件，篡改审计可后加 inotify 告警（v1.1 候选） |
| 预热实例（`__prewarm__`）调用 | 预热实例无租户凭据，JWT 缺失即拒——沿用三插件既有跳过逻辑的先例 |

---

## 5. 契约（接口冻结——多智能体并行开发的唯一事实源）

**以下契约各方必须逐字遵守。任何一方发现契约不可行，先改本文档并通知所有方，再改代码。**

### 5.1 渲染服务 HTTP API

服务名 `handbook-render`（compose 服务名同），监听 `:8081`，仅 `yx-tenant-net`，无公网端口映射。

```
POST /render
Authorization: Bearer <租户JWT>
Content-Type: application/json

请求体:
{ "projectId": string,            // 研学项目 ID
  "audience": "student"|"teacher",
  "expectedRevision": number,     // 策划版本（用户看到的版本；与后端 /render 的 revision 不符 → 409）
  "handbookVersion": number,      // 手册版本号（用户选定）
  "format": "docx"|"pdf" }

> 契约补注（2026-12-18 WP1 实现时发现，按 §8.5 先改文档）：原稿请求体漏了
> `expectedRevision`。插件既有逻辑要求「用户看到的策划版本 = 渲染依据的
> 版本」，否则拒绝制作（防过期内容出文件）；服务端必须拿到它才能做
> 409 版本过期拒绝（后端 /render 视图返回 revision，但请求里没有可比对
> 的值）。字段沿用插件既有命名，语义不变。

成功 200:
{ "ok": true,
  "fileName": string,             // 后端入库文件名（含 edition+digest）
  "edition": string,              // v{ver}-r{rev}-{hash32}
  "digest": string,               // {sha256hex}.{ext}
  "title": string,
  "inputRevision": number,
  "handbookVersion": number,
  "format": "docx"|"pdf",
  "bytes": number }

失败（HTTP 状态码即语义）:
409 { "error": "handbook_version",  "message": "手册内容已更新，请重新制作" }   // 原样透传后端
403 { "error": "handbook_untrusted"|"forbidden", "message": ... }             // 同上透传
404 { "error": "not_found", ... }                                             // 项目不存在/无权
422 { "error": "render_input", "message": string }                            // 参数校验
500 { "error": "render_failed"|"sign_failed"|"verify_mismatch", "message": string }

GET /healthz  → 200 {"ok":true,"libreoffice":bool,"python":bool}   // 平台探针用
```

**内部管理接口（仅 spawner 调用，同端口但要求 `x-yx-admin` 共享头）：**

```
POST /admin/revoke   { "tenantId": string, "instanceId": string }
  → 200 {"ok":true,"revoked":bool}   // 吊销密钥对并出注册表
  鉴权头: x-yx-admin: <YX_HANDBOOK_ADMIN_TOKEN>（平台侧共享，实例黑名单）
```

### 5.2 环境变量契约

| 变量 | 谁持有 | 说明 |
|---|---|---|
| `YX_TENANT_TOKEN_SECRET` | spawner、研学后端、**渲染服务**（新增） | JWT 验签共享密钥；实例 FORBIDDEN 已有 |
| `YX_HANDBOOK_RENDER_BASE` | **实例 env**（spawner 注入） | 固定值 `http://handbook-render:8081` |
| `YX_HANDBOOK_KEYS_DIR` | 渲染服务 | 默认 `/data/keys`，0700 卷挂载点 |
| `YX_HANDBOOK_REGISTRY_FILE` | 渲染服务 | 默认 `/data/registry/handbook-public-keys.json`（写） |
| `YX_HANDBOOK_PUBLIC_KEYS_FILE` | 研学后端 | 同卷只读挂载同路径（读）——**后端现有代码变量名，不改** |
| `YX_HANDBOOK_STORE_DIR` | 研学后端 | 独立私有卷，后端现有代码变量名 |
| `YX_HANDBOOK_ADMIN_TOKEN` | spawner、渲染服务 | revoke 接口共享头令牌；实例 FORBIDDEN 新增 |
| `YX_STUDY_API_BASE` | 渲染服务（新增）+实例（已有） | 后端内网地址 |
| `YX_HANDBOOK_RENDER_CONCURRENCY` | 渲染服务 | 默认 2 |
| `DSH_OFFICE_PYTHON` | 渲染服务 | 镜像内 venv 路径（沿用离线验收变量名） |

### 5.3 注册表文件格式（后端既有代码的消费契约，一字不改）

```json
{
  "<tenantId>": {
    "<instanceId>": "<Ed25519 SPKI PEM 字符串（\\n 转义）>"
  }
}
```

原子写：`write tmp → fsync → rename`。后端每次请求现读（现状如此），无缓存失效问题。吊销=从 JSON 移除该实例键。

### 5.4 签名载荷格式（既有契约，不改）

```
message = "yx-book-v1:" + sha256hex(Authorization 头原文) + ":" + fileName
signature = Ed25519_sign(privateKey, message)  → base64url → x-yx-handbook-signature 头
fileName = projectId + "-" + audience + "-" + edition + "-" + digest
edition  = "v" + handbookVersion + "-r" + inputRevision + "-" + sha256hex(canonical source)[0:32]
digest   = sha256hex(fileBytes) + "." + format
```

### 5.5 插件侧行为契约

`study_make_handbook_document`（study-manual）及 deck-studio 对应入口：

1. 读本实例 `/data/tenant/token`（沿用既有读取逻辑，预热实例无凭据→明确报错「工作台初始化未完成」）
2. `POST $YX_HANDBOOK_RENDER_BASE/render`，超时 120s（PDF 渲染慢），一次性整体响应
3. 成功→按既有逻辑登记 artifact 并返回下载链接（链接格式不变：经实例网关的 `/study/api/projects/:id/planning/handbooks/...`）
4. 409/403 原文转述给用户；网络失败报「手册制作服务暂时不可用，请稍后重试」
5. **离线开发路径保留**：`DSH_OFFICE_PYTHON` 显式设置且 `YX_HANDBOOK_RENDER_BASE` 缺失时走旧本地渲染（`verify-study-handbook-local.mjs` 依赖此路径）——两条路在代码里显式分叉，不做隐式回退

> 实现补注（2026-12-18 WP3，按 §8.5）：**deck-studio 的 PPTX 手册（`study_generate_handbook_deck`）不在本期远程链路内**——§2.3 明确「本期只做 DOCX/PDF」，渲染服务的 `format` 只接受 `docx|pdf`。因此 deck-studio 的 `storedSource` 仍走离线本地路径（需要 `YX_HANDBOOK_PRIVATE_KEY_FILE`，与今日生产一致：本就因缺私钥而不可用，无回归）；远程模式下该入口给出明确出口提示「请先制作 Word/PDF 手册」。`study_make_handbook_document`（study-manual 的 DOCX/PDF）走远程。

### 5.6 实例 env 注入（spawner `buildTenantEnv` 追加一项）

```
...(this.instances.handbookRenderBase ? { YX_HANDBOOK_RENDER_BASE: this.instances.handbookRenderBase } : {})
```

config 链：`YX_HANDBOOK_RENDER_BASE`（spawner env，compose 里固定 `http://handbook-render:8081`）。**不注入时插件报「尚未开通」——保持现状文案，向后兼容。**

---

## 6. 工作包分解（多智能体分工）

依赖关系：`WP0 → {WP1, WP2, WP3} → WP4 → WP5 → WP6`。WP1/2/3 互相零文件重叠，可完全并行。

### WP0 契约评审与开工确认（半小时，人机共同）

- 用户+牵头 agent 评审本文档第 3/5 章，锁定契约
- 确认与并行会话（photo-deck/pptx-render 所有者）无冲突：**他们不动 `services/handbook-render`、`deploy/cloud/docker-compose.yml` 的 backend/spawner 段、study-manual 插件**——如有交叉，先串行协商
- 产出：本文档状态改「已锁定」，记录到 OPS-HANDOVER

### WP1 渲染服务本体（核心大头，1 个 agent 独占）

**文件所有权**：`services/handbook-render/**`（全新目录）、`deploy/images/handbook-render/`（Dockerfile）

- Node+TypeScript fastify 服务（照抄 spawner/backend 的基建风格：`tsx` 直跑、错误格式、健康检查）
- 模块拆分：`jwt.ts`（验签）、`registry.ts`（密钥生成/持久化/注册表原子写）、`render.ts`（python-docx 调用+LibreOffice 转换+字体核验——**逻辑移植自** `plugins/study-manual/src/stored-office.ts`+`office-runtime.ts`，允许复制后改造，不从实例镜像反向依赖）、`upload.ts`（签名+POST+回读比对）、`queue.ts`（并发闸）
- Dockerfile：node 基底 + python3 + venv（照抄 harness 镜像 office-venv 段）+ `libreoffice-writer-nogui`+`fonts-noto-cjk`（用腾讯云 debian 源，参照 yx-pptx-render 配方）
- 单元测试：JWT 验签正/负例、注册表原子写（并发写不截断）、签名格式与后端 `handbook-files.ts` 互验（**用后端真实代码跑 roundtrip 测试**——这是最关键的一个测试）
- 退出标准：`node --test` 全绿 + 容器内 `GET /healthz` 报 libreoffice/python 可用

### WP2 平台接线（1 个 agent 独占 compose+spawner+后端配置）

**文件所有权**：`services/spawner/src/**`（仅 config.ts/instances/manager.ts/entrypoint 黑名单）、`deploy/cloud/docker-compose.yml`、`deploy/cloud/.env` 模板、`study-mock/server` 零改动

- spawner：`buildTenantEnv` 注入 `YX_HANDBOOK_RENDER_BASE`；FORBIDDEN 黑名单加 `YX_HANDBOOK_ADMIN_TOKEN`/`YX_HANDBOOK_PRIVATE_KEY_FILE`；实例销毁钩子调 `POST /admin/revoke`（失败只记日志不阻塞销毁）
- compose：新增 `handbook-render` 服务（build、卷、网络、healthcheck、restart）；backend 增加两个 env + 两个卷挂载（registry ro、store rw）；spawner 增加 admin token env
- 卷：`handbook-keys`（rw，仅渲染服务）、`handbook-registry`（渲染服务 rw、后端 ro）、`handbook-store`（rw，仅后端）
- 密钥生成：`YX_HANDBOOK_ADMIN_TOKEN` 用 `openssl rand -hex 32` 进 `.env`（不进 git）
- 测试：spawner 既有测试更新（env 断言）+ 销毁钩子负例
- 退出标准：`docker compose config` 渲染正确 + spawner 测试全绿

### WP3 插件改造（1 个 agent 独占）

**文件所有权**：`plugins/study-manual/src/**`、`plugins/study-deck-studio/**`（注意 deck-studio 有 lib/ 编译产物副本要同步）

- `stored-source.ts`/`stored-office.ts` 分叉：远程路径（默认）+ 离线路径（显式 env 触发）
- 远程实现：读 token → 调服务 → 登记 → 错误转述（5.5 契约）
- 更新 `stored-handbook.md`：把「未覆盖生产密钥发放」改为实际架构描述（这文档是设计契约的一部分，必须同步）
- 测试更新：既有测试保持离线路径；新增远程路径 mock 测试（fetch 拦截）
- 退出标准：插件测试+typecheck+build 全绿

### WP4 端到端集成验证（1 个 agent，等 WP1+2+3 就位）

- 扩展 `scripts/verify-study-handbook-local.mjs`：起完整 docker-compose 栈（渲染服务+后端+spawner 迷你版）走通六份文件全链
- 负例矩阵必测：改一个字节重传（应 400）、错版本（应 409）、吊销后新渲染（应 403）、无令牌（应 401/403）、注册表缺失（后端 fail-closed）
- 并发压测：并行渲染 ×4（验证并发闸 2 排队生效）；连续渲染 ×10 无句柄泄漏
- 产出：验收报告写进本文档附录

### WP5 生产部署（**单一 owner，串行执行，其他人冻结**）

部署顺序与雷区（全部来自血泪教训，见 OPS-HANDOVER）：

1. **冻结通知**：部署期间其他会话不得动服务器树/compose/实例镜像
2. 构建 `yx-handbook-render` 镜像（服务器本地构建，注意 compose env 链 `--env-file .env --env-file proof.env --env-file student-a5.env`）
3. 建卷 → 起渲染服务 → healthz 验证
4. 后端加 env+卷 → recreate（**研学后端短暂中断，选低峰**）→ 验证注册表文件可见
5. spawner 加 env → recreate（**overlay 链纪律：读运行容器 label 权威链重建，铁律见 OPS-HANDOVER 第 3 章**）
6. **插件进实例镜像 → 重建镜像 → 新 overlay pin**（每 release overlay 硬编码 canary pin 是既定模式：新建 `/root/yx-deploy-<sha>-<ts>/release.yml` 加链尾，不能只改 .env——实证教训 2026-12-17）
7. 滚动实例（republish 端点，连接感知延迟机制会保护在线用户）
8. 端到端生产验证（WP6）通过前不回滚任何配置；失败回滚=旧 overlay 链重建+实例回滚

### WP6 生产实证（部署 owner 或用户指定）

- 真实项目制作学生+教师 Word/PDF 四份文件
- 两条流程阻断解除截图
- 下载文件人工开卷验证中文排版
- 负例抽查：直接 curl 伪造上传应 403/400
- OPS-HANDOVER + AGENTS.md 部署实录更新；Hindsight 录入

---

## 7. 风险登记

| 风险 | 等级 | 缓解 |
|---|---|---|
| LibreOffice nogui 转换中文字体缺失/错位 | 中 | `fonts-noto-cjk`+字体核验门（既有 `inspectPdfFonts`）；WP4 必须人工开卷看 PDF |
| 后端 recreate 中断期间用户操作报错 | 低 | 低峰执行+提前公告；后端启动快（秒级） |
| 渲染服务单点故障=手册功能全停 | 低 | 功能本就不可用现状，不会更糟；restart:unless-stopped |
| 并行会话同时改 compose/spawner | **高** | WP0 冻结协商+第 8 章纪律+动手前查文件 mtime |
| 私钥卷丢失=全部实例要重新渲染登记 | 低 | 卷备份纳入既有备份范围；丢了只是历史文件无法重验，已入库文件无恙 |
| 实例 Agent 构造巨量渲染请求耗资源 | 低 | 并发闸+单文件 12MiB 上限+低频业务；后续可加每租户速率限制（v1.1） |
| transport/radar 等树上分叉在重建镜像时丢失 | **高** | 构建前 diff 服务器树 vs git（既定纪律）；本计划 WP5 步骤 6 前强制 diff |

## 8. 协同纪律（多智能体红线，违反=互相毁工作）

1. **文件所有权即边界**：WP 表里的文件所有权列表是排他的。要动别人的文件，先在本计划文档留言协商。
2. **服务器树不是 git 仓库**：`/root/yx-workbench-cloud` 是多会话 rsync 累积体，落后且分叉于 git。**任何会话部署前必须 `diff -r` 对比目标目录**，发现别人未落 git 的改动先通报再动手。
3. **compose 是最高危共享文件**：一次只允许一个会话编辑；编辑前先 `md5sum` 记录，编辑后 diff 确认只改了预期行。
4. **实例镜像重建是全局事件**：会带走树上所有插件的当前状态。重建前必须确认树上没有别人未完成的半成品。
5. **契约变更先改文档**：第 5 章任何变更，先更新本文档+commit，再改代码。
6. **提交纪律**：各 WP 独立分支，commit message 带 `[handbook-verify]` 前缀便于追踪；合并前 WP4 集成测试必须绿。
7. **进度可见**：各 WP 开工/完工时在 OPS-HANDOVER 追加一行状态（时间+会话标识+状态），防止两个会话撞进同一个 WP。
8. **keys/secrets 零落 git**：`YX_HANDBOOK_ADMIN_TOKEN`、密钥对、registry 卷内容永不进仓库；`.env` 只进服务器。

## 9. 时间线建议（参考，非承诺）

- WP0 评审：立即
- WP1+WP2+WP3 并行：1-2 天（WP1 是大头）
- WP4 集成：半天
- WP5+WP6 部署实证：半天（低峰窗口）
- 总计约 2-3 天端到端，比原估「半天到一天」更现实——因为多智能体并行但集成与部署必须串行。

## 10. 未决问题（不阻塞开工，部署前需答）

1. **是否保留实例内办公渲染工具链**？手册渲染搬走后实例里 office-venv 仍有别的用途（物料/方案导出？）——保留，但镜像瘦身另案。
2. **A5 试点链路（student-a5）是否也走手册核验**？a5 env 链已在 compose 里，渲染服务对它透明——默认支持，实证时顺带验证。
3. **吊销后用户误操作旧实例残留令牌**？令牌 TTL 短+吊销即出注册表，风险窗口分钟级，可接受。
4. **registry 卷跨主机迁移**？当前单主机部署，卷即真相；多主机是平台级课题，不在本计划。


---

## 附录 A：WP0–WP4 实现与验收记录（2026-12-18）

> 执行会话：Codeium/DeepSeek 会话（lead）。分支：`task/cloud-wave2` 工作区（未提交，见 §A.6）。

### A.1 WP0 契约评审

- 与并行会话无冲突：`deploy/cloud/docker-compose.yml` 的其他 worktree 改动（image-ratio-fix，Dec 11）已过时；`plugins/study-material-design` 的 p15 worktree 未动本计划文件。
- 契约补注两处（按 §8.5 先改文档）：
  1. §5.1 请求体补 `expectedRevision`（插件既有语义：用户看到的策划版本 = 渲染依据版本，不符 → 409）。
  2. §5.5 补注：deck-studio 的 PPTX 手册（`study_generate_handbook_deck`）**不在本期远程链路内**（§2.3 本期只做 DOCX/PDF）；远程模式下该入口给出明确出口提示。

### A.2 WP1 渲染服务（`services/handbook-render/**` + `deploy/images/handbook-render/Dockerfile`）

- 模块：`jwt.ts` / `registry.ts` / `queue.ts` / `render.ts` / `upload.ts` / `app.ts` / `main.ts`；`src/office/*` 与 `vendor/python/*` 为 `plugins/study-manual` 的移植副本（允许复制后改造）。
- HTTP：`POST /render`、`GET /healthz`、`POST /admin/revoke`（`x-yx-admin`）。
- 测试：`DSH_OFFICE_PYTHON=… node --test services/handbook-render/test/*.test.mjs` → **16/16 通过**（含与后端真实 `handbook-files.ts` 的签名/验签 roundtrip、并发注册表原子写、吊销、PDF 字体核验门、注册表缺失 fail-closed）。
- 类型检查：`npx tsc -p services/handbook-render/tsconfig.json` 通过（0 错误）。

### A.3 WP2 平台接线

- `services/spawner/src/config.ts`：新增 `instances.handbookRenderBase`（`YX_HANDBOOK_RENDER_BASE`）与 `instances.handbookAdminToken`（`YX_HANDBOOK_ADMIN_TOKEN`）。
- `services/spawner/src/instances/manager.ts`：`buildTenantEnv` 注入 `YX_HANDBOOK_RENDER_BASE`（未配置不注入）；`destroyInstance` 调 `POST /admin/revoke`（失败只记日志不阻塞销毁）。
- `deploy/images/harness/entrypoint.mjs`：FORBIDDEN 加 `YX_HANDBOOK_ADMIN_TOKEN`、`YX_HANDBOOK_PRIVATE_KEY_FILE`。
- `deploy/cloud/docker-compose.yml`：新增 `handbook-render`（172.32.40.14:8081，卷 handbook-keys/handbook-registry，healthcheck）；study-backend 加 `YX_HANDBOOK_PUBLIC_KEYS_FILE`（registry 卷 ro）+ `YX_HANDBOOK_STORE_DIR`（handbook-store 卷）+ 两卷挂载；spawner 加 `YX_HANDBOOK_RENDER_BASE`/`YX_HANDBOOK_ADMIN_TOKEN`；新增三个卷。YAML 经 Python 解析验证。
- `deploy/cloud/.env.example`：加 `YX_HANDBOOK_ADMIN_TOKEN`。
- 测试：spawner 全量 **368 pass / 0 fail**（4 skip 为 opt-in）；含新增 env 注入断言与销毁吊销钩子（成功/失败不阻塞）测试。

### A.4 WP3 插件改造

- `plugins/study-manual/src/stored-source.ts`：新增 `storedSourceRemote`（`POST $YX_HANDBOOK_RENDER_BASE/render`，120s，409/403 原文转述，网络失败「手册制作服务暂时不可用，请稍后重试」）；`remoteRenderBase()` / `offlineLocalMode()` 显式分叉。
- `plugins/study-manual/src/stored-office.ts`：远程（默认）→ 服务；离线（`DSH_OFFICE_PYTHON` 显式且无渲染地址）→ 旧本地渲染；都没有 → 「尚未开通」。
- `plugins/study-deck-studio/src/stored-handbook.ts`：远程模式下 PPTX 入口给明确出口提示（见 §5.5 补注）。
- `plugins/study-manual/document-api.ts`：导出远程辅助函数。
- `plugins/study-manual/stored-handbook.md`：信任边界段更新为隔离渲染签名服务架构。
- 重建 `plugins/study-manual/lib` 与 `plugins/study-deck-studio/lib`（gitignored 构建产物）。
- 测试：study-manual **58/58**（含新增 6 条远程路径 mock 测试）、study-deck-studio **90/90**；两者 `tsc --noEmit` 0 错误。

### A.5 WP4 端到端验证

- 离线路径（§5.5 保留）：`DSH_OFFICE_PYTHON=… node --test scripts/verify-study-handbook-local.mjs` → **通过**，真实生成 6 份文件（学生/教师 × DOCX/PDF/PPTX）。修复了该脚本因阶段闸门（后加）失败的问题：补 `POST /ahead {through:'handbook'}` 与本地用户模式（`NODE_ENV=test` + `YX_LOCAL_TRUST_BROWSER=1`）。
- 远程路径（新增 `scripts/verify-handbook-render-e2e.mjs`）：单进程内真实后端 + 真实渲染服务 + 迷你 spawner（签 JWT）：
  - 四份文件全链（学生/教师 × Word/PDF）→ 后端验签落盘、下载字节一致（PDF 经真实 LibreOffice 转换 + 中文字体核验门）：**通过**。
  - 负例矩阵：无令牌 401、错版本 409、改一个字节 400、吊销后 403（`handbook_untrusted`）、注册表缺失 fail-closed 503（`handbook_store`）：**通过**。
  - 并发 ×4（并发闸上限 2 排队）+ 连续 ×10：**通过**。
  - 命令：`TMPDIR=/tmp DSH_OFFICE_PYTHON=… SOFFICE=<soffice 包装> node --test scripts/verify-handbook-render-e2e.mjs`（本机 LibreOffice 由已有 a5 渲染镜像提供；CI/生产用镜像内 soffice）。

### A.6 遗留

- **WP5/WP6 生产部署未执行**（需低峰窗口 + 服务器树 diff 排雷 + overlay 链纪律，见 §6 WP5）。
- 工作区改动未提交：接手时仓库处于 `pull --rebase --autostash` 后的半冲突状态（3 个 unmerged 文件）。已按已提交的对应版本（`c2881db` 的 workspace-links 特性、`954c886` 的 deferred-refresh 特性）解决冲突并验证测试；`docs/deploy/simtest-20261210.md` 及未跟踪截图保留。本计划改动建议按 §8.6 用 `[handbook-verify]` 前缀单独提交。
- `scripts/verify-study-handbook-local.mjs` 的修复属 WP4 顺手修复（原脚本因阶段闸门早已失效，非本计划引入）。
