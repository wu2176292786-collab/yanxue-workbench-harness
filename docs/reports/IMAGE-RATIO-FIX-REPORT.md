# 图像工作台比例问题修复报告（GB-4）

- 分支：`fix/image-ratio`（本 worktree `image-ratio-fix/`，未 push、未合并、未部署）
- 基线：`f503fb3`
- 日期：2026-12-11
- 范围：只改本 worktree。没有动 harness-poc 原目录、主体、preview-fix；没有碰腾讯云、没有重启任何服务、没有发起任何真实生图。

---

## 0. 结论

六个问题里五个在本地代码层修好并有测试，一个（flare 静默改比例、sunburst 拥堵）属于上游行为，只做了提示和可配置化。**没有做任何真实生图验证**：全部证据来自单元测试 + 假上游（mock），不消耗配额、不碰云端。

核心改动是新建了一份全仓库唯一的**生图模型能力表** `study-mock/server/src/image-model-capabilities.json`（12 个比例 ↔ 像素 ↔ 每个模型接受/拒绝/改比例），三处消费它：实例入口（工作台比例下拉）、模板中心（给 Agent 的画幅建议）、物料模式（按当前模型过滤比例）。原来模板侧写死的三比例表被删掉了。

---

## 1. 逐项改动

### 1.1 CHANNEL_ASPECTS 写死三比例 → 读统一能力表

| 文件 | 做法 |
|---|---|
| `study-mock/server/src/image-model-capabilities.json`（新） | 唯一数据源。12 个比例各自的 size；`minimax-H3` 接受 11 个、拒绝 7:1（宽高比超出 1:3–3:1）；`gpt-image-2.6-flare` 全部不拒但 3:1 / 7:1 / 7:5 会被改比例；`gpt-image-2.6-sunburst` 标 `degraded`（拥堵）；表里没有的模型只给 1:1 / 3:2 / 2:3。每条都带 `evidence`（实测/文档依据）。 |
| `study-mock/server/src/templates/image-capabilities.ts`（新） | 读取 + 求交集：`channelAspects(caps, modelIds?)` = 所列模型都接受的比例（按主表顺序）；不传模型时取所有已知模型的交集。 |
| `study-mock/server/src/templates/model.ts` | 删掉写死的三比例表，改成 `channelAspects(CAPABILITIES)`。模板展开不再把 4:3、16:9、2:1 悄悄改成 3:2 / 2:3。 |
| `study-mock/server/package.json` | `build` 末尾把 JSON 拷进 `dist/`（tsc 不拷 JSON；`dist` 运行时读同一份文件，没有第二份数据）。 |

模板中心现在的结果（13 个种子模板）：背景板 2:1 → **2:1**（原来 3:2）、手举牌 4:3 → **4:3**（原来 3:2）、胸牌 3:4 → **3:4**（原来 2:3）、条幅 4:1 → **3:1**（原来 3:2，裁切保留比例从 38% 提到 75%）、手环 8:1 → 3:1（保留约 37%，仍然提示「成品需重新延展」）。

### 1.2 每日限额提示不清晰

- `YX_IMAGE_DAILY_LIMIT` **没有改**（`services/gateway-front/src/config.ts` 未改动，仍是默认 10）。
- `plugins/study-material-design/src/client/studio/errors.ts`（新）：把插件抛出的 `openai-compat image request failed (422): {json}` 剥成一句人话。限额用尽显示「今日生图张数已用完（已用 10/10 张），明日 00:00 重置。」；其它网关错误显示网关那句人话（去掉 `[YX:…]` 标记）；解析不出结构时原样返回，不吞错误。
- `StudioSlots.tsx:579` 改为显示 `humanizeStudioError(api.error)`。
- 局限：只作用于物料面板的报错；插件原生生成面板仍显示原始串。

### 1.3 7:1 与物料模式吸附

三层防护，都从同一份能力表来：

1. **实例入口** `deploy/images/harness/entrypoint.mjs`：`openaiCompatSizes` 不再内联，改成 `sizesTable(channelAspects(capabilities, 目录里的生图模型))`。目录里有 minimax-H3（或任何能力表里没有的模型）时，7:1 不进下拉。启动日志会打印开放了哪些比例、没开放哪些。
2. **物料模式** `studio/capabilities.ts`（新）+ `StudioSlots.tsx`：从 `GET /study/api/image-capabilities` 读能力表，按当前模型过滤 `api.ratios` 后再吸附。条幅 6 个尺寸、手环 3 个尺寸在 H3 下落到 3:1，不再落到必然 400 的 7:1。读不到能力表 / 模型不在表里 / 过滤后为空 → 不过滤，绝不清空用户的选择。
3. **提示**：当前模型会把这个比例改掉时（flare 压超宽），尺寸旁的提示会补一句原因（来自能力表 `distorts`）。

### 1.4 网关吞掉上游 400 原因

- `services/gateway-front/src/errors.ts`：
  - `NATIVE_TYPES` 增加 `bad_request_error` / `invalid_request_error`。
  - 上游 400 的原文经 `sanitizeUpstreamMessage`（去换行、遮链接 / Bearer / `sk-` / `key=value` / 32 位以上裸串 / 绝对路径，截断 200 字）后放进 `details.upstream_message`，`details.reason` 区分 `unsupported_image_size` / `invalid_parameters`。
  - 用户看到的 message：尺寸相关 → 「该模型不支持这个尺寸/比例：invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)」；其它 → 通用文案 +「（上游原因：…）」。
  - 顺带修了一个同类小 bug：`credits_insufficient` 漏在 `ENUM` 外，带这个标记的 402 会被误报成 400「请求内容不完整」。**这是我主动加的，不在任务清单里**，一行 + 一条测试。
- `deploy/gateway/hooks/yanxue_guard.py`：同一套规则的 python 版（`classify_exception` 把上游 400 / bad_request 从「500 服务开小差」改成 400 `invalid_request` 并附脱敏原因）。放在内容审核判断之后，带 `content_policy` 的 400 仍归内容审核。
- 两份实现由一条跨语言测试盯着（同一批样本比对脱敏结果与归类）。

### 1.5 图生图 / 「改一下」绑死 sunburst

- `deploy/images/harness/image-capabilities.mjs`（新）`chooseEditModel`：优先级 `YX_IMAGE_EDIT_MODEL`（按实例覆盖）→ 平台目录 `imageEditModel` → 目录最后一个模型（原逻辑）。目录首选被标 `edit=no` 时换成已验证可编辑的模型；只是「拥堵」（`degraded`）**不自动换**，但启动时打一行警告。
- `entrypoint.mjs`：`openaiCompatModel`（默认生图模型）保持原逻辑不动；`openaiCompatEditModel` 单独按上面选。
- **默认行为没变**：仍然是 sunburst。原因是能力表里 H3 / flare 的图生图链路都是 `unverified`（网关日志里没有任何 `/v1/images/edits` 请求），悄悄换过去会把「拥堵」变成「完全不能编辑」。sunburst 拥堵本身修不了。

### 1.6 网关日志补 model / size / error code

- `services/gateway-front/src/app.ts`：`gateway_request` 事件增加 `model`、`size`（只认 `数字x数字` 形状）、`error_code`。请求体、请求头、密钥仍然不落盘（有测试盯着）。

---

## 2. 测试

全部在本 worktree 跑，没有网络依赖（网关用假上游、后端用临时目录）。

```sh
# 1) 实例入口的能力表 + 入口脚本/Dockerfile 守卫
node --test deploy/images/harness/*.test.mjs
#   ℹ tests 45   ℹ pass 45   ℹ fail 0        （其中新增 15 条）

# 2) 网关错误信封 + 访问日志（含 TS↔python 交叉校验）
cd services/gateway-front && node --test --test-concurrency=1
#   ℹ tests 53   ℹ pass 53   ℹ fail 0        （原有 38 + 新增 15）

# 3) 研学后端：能力表、模板画幅、/api/image-capabilities、全量回归
cd study-mock/server && node --test --test-concurrency=1
#   ℹ tests 211   ℹ pass 202   ℹ fail 0   ℹ skipped 9   （9 个跳过是原有的）

# 4) 物料插件：报错文案、按模型过滤比例、全量回归
node --test plugins/study-material-design/tests/*.test.ts
#   ℹ tests 66   ℹ pass 65   ℹ fail 1
#   ✖ 项目对话取最近有效主会话…（projectConversations is not a function）
#     → 改动前就是红的（基线 49/50），与本次无关

# 5) litellm 钩子
cd deploy/gateway/hooks && python3 -m unittest test_yanxue_guard
#   Ran 21 tests … OK                      （原有 13 + 新增 8）

# 类型检查 / 构建
./services/gateway-front/node_modules/.bin/tsc -p services/gateway-front/tsconfig.json          # exit 0
./study-mock/server/node_modules/.bin/tsc -p study-mock/server/tsconfig.json --noEmit           # exit 0
plugins/study-material-design: npx tsc --noEmit
#   src/client/pages/index.tsx(17,36): error TS2741: Property 'openChat' is missing …
#   → 用 `git archive HEAD` 取出基线单独跑，同样报这一条，与本次无关
plugins/study-material-design: npm run build   # tsdown 通过
study-mock/server: npm run build                # tsc + 拷贝能力表通过，dist 下能读到 11 个比例
```

任务要求的五项覆盖对应关系：

| 要求 | 覆盖它的测试 |
|---|---|
| 12 个比例各自映射到自己的 size | `deploy/images/harness/image-capabilities.test.mjs`「12 个比例各自映射到自己的 size」；`study-mock/server/test/image-capabilities.test.mjs` 同名用例（标签与像素自洽、互不重复） |
| 模板/物料不再只认三比例 | `study-mock/server/test/image-capabilities.test.mjs`「每种物料都拿到自己的最接近比例」（用到 ≥8 个不同比例、没有 7:1）；`templates.test.mjs` 种子模板期望值更新为 2:1 / 4:3 / 3:4 / 3:1 |
| H3 下不再发 7:1，条幅/手环不落到 7:1 | `plugins/.../tests/studio-capabilities.test.ts`「条幅 6 个尺寸、分队手环 3 个尺寸在 H3 下落到 3:1」+「16 种物料全部尺寸没有任何一个吸到会被拒绝的比例」+ 反证（不过滤时确实吸到 7:1）；入口侧「目录里有 minimax-H3 时不开放 7:1」 |
| 限额提示文案清晰 | `plugins/.../tests/studio-errors.test.ts`（8 条，含带明细 / 不带明细 / 非限额错误 / 解析失败不吞错） |
| 上游 400 原因传到用户可见层 | `services/gateway-front/test/upstream-reason.test.mjs`：用诊断报告里的 H3 原文走假上游，断言用户看到的整句、`details.reason`、密钥/路径/链接不漏；另有与 python 钩子的交叉校验 |

另外验证了 Dockerfile 的构建上下文：`Dockerfile.dockerignore` 原来整层排除 `study-mock/`，已改成逐层放行到 `study-mock/server/src/image-model-capabilities.json` 这一个文件。用一次性的 `FROM scratch` 构建确认：能力表和 `image-capabilities.mjs` 能拷进上下文，`study-mock/server/src/app.ts` 仍然被排除。临时 Dockerfile 用完已删。

---

## 3. 没修 / 没验证

- **flare 静默改比例：上游行为，未改。** 能力表里记为 `distorts`，物料面板会提示，但出图比例仍然不对。压测第 3 轮手环请求 1536x192、返回 1536x559 这类问题需要换模型或上游支持才能解决。
- **sunburst 拥堵：上游行为，未改。** 图生图默认仍是它。
- **没有做真实生图。** 12 个比例里 H3 只对 3:2 / 2:3 / 9:16 / 2:1 按表内像素实测过（来自诊断报告），其余是按文档规则 + 同比例实测推断；flare 的 7:5 / 16:9 / 2:1 / 4:9 / 3:1 / 7:1 表内像素没有直接测过。能力表的 `evidence` 字段逐条写明了这一点。
- **H3 / flare 的图生图（`/v1/images/edits`）没有验证。** 所以没有把编辑模型切过去。
- **插件 0.12.5 仍然是一个渠道一张比例表。** 入口取的是「目录里所有生图模型都接受」的交集：如果某个实例的目录里只有 flare + sunburst（没有 H3），7:1 仍会出现在下拉里——此时选 H3 也用不了（目录里没有它）。只有当目录里出现能力表里没有的新模型时，该实例会收窄到 1:1 / 3:2 / 2:3，直到有人验证后把它写进能力表。
- **已有实例的用户层 profile 会盖住 bundle 层。** 用户实例的 `/data/dsh-home/profiles/study-lite/cordis.patch.yml` 里有一份用户自己写的 image-gen 配置（`openaiCompatModel: minimax-H3`）。如果那份里也带着 `openaiCompatSizes`（含 7:1）或 `openaiCompatEditModel: sunburst`，入口下发的修正不会生效；物料模式有客户端过滤兜底，但插件原生的比例下拉仍会出现 7:1。我没有登录实例核对这一点。
- **入口脚本本身没有端到端跑过**（它要求镜像里的 `/opt/harness/deploy/profiles/study-lite`）。验证的是：语法检查、纯函数模块的 15 条测试、以及「入口脚本里不再内联任何像素尺寸 / Dockerfile 带着能力表」的源码级断言。
- 模板侧 A4 / A5 竖版（≈1:1.414）仍落到 2:3 或 3:4：能力表里没有 5:7。

---

## 4. 需要你决定

1. **要不要部署**（我没碰云端）。顺序建议：网关 `gateway-front` 重建 → `litellm` 单独 restart（钩子是挂载卷，compose up 不触发）→ 研学后端 `yx-study-backend` 重建 → 实例镜像重建并滚动实例（注意磁盘空间和 compose 里 `YX_INSTANCE_IMAGE` 的改法）。实例镜像必须重建，否则入口脚本读不到能力表、比例表不会下发。
2. **每日 10 张限额**：按要求没改。要不要调高由你定。
3. **图生图模型**：验证 H3 或 flare 能不能走 `/v1/images/edits`（会消耗 1–2 张配额）之后，再决定是改平台目录的 `imageEditModel`，还是给实例注入 `YX_IMAGE_EDIT_MODEL`。
4. **7:1 的去留**：现在是「目录里有 H3 或未知模型就不开放」。如果你希望 sunburst-only 的实例保留 7:1，需要先实测 sunburst 对 3584x512 的表现。
5. **`credits_insufficient` 的 ENUM 修正**是否保留（见 1.4）。

---

## 5. 变更清单

```
 deploy/gateway/hooks/test_yanxue_guard.py          |  93 ++++++
 deploy/gateway/hooks/yanxue_guard.py               |  64 +++-
 deploy/images/harness/Dockerfile                   |   4 +
 deploy/images/harness/Dockerfile.dockerignore      |   9 +-
 deploy/images/harness/entrypoint.mjs               |  44 +--
 deploy/images/harness/image-capabilities.mjs       | 136 ++++++++
 deploy/images/harness/image-capabilities.test.mjs  | 173 ++++++++++
 .../src/client/studio/StudioSlots.tsx              |  19 +-
 .../src/client/studio/capabilities.ts              |  82 +++++
 .../src/client/studio/errors.ts                    |  71 +++++
 plugins/study-material-design/src/passthrough.ts   |   3 +-
 .../tests/studio-capabilities.test.ts              | 105 ++++++
 .../tests/studio-errors.test.ts                    |  77 +++++
 services/gateway-front/src/app.ts                  |  38 ++-
 services/gateway-front/src/errors.ts               |  75 ++++-
 .../gateway-front/test/upstream-reason.test.mjs    | 353 +++++++++++++++++++++
 study-mock/server/package.json                     |   2 +-
 study-mock/server/src/app.ts                       |  20 +-
 .../server/src/image-model-capabilities.json       |  55 ++++
 .../server/src/templates/image-capabilities.ts     | 141 ++++++++
 study-mock/server/src/templates/model.ts           |  34 +-
 .../server/test/image-capabilities-route.test.mjs  |  44 +++
 .../server/test/image-capabilities.test.mjs        | 146 +++++++++
 study-mock/server/test/templates.test.mjs          |  42 ++-
 24 files changed, 1763 insertions(+), 67 deletions(-)
```

部署时三处文案/规则必须同步（代码里有注释）：`services/gateway-front/src/errors.ts` ↔ `deploy/gateway/hooks/yanxue_guard.py`；`deploy/images/harness/image-capabilities.mjs` ↔ `study-mock/server/src/templates/image-capabilities.ts`（两边由交叉校验测试盯着）。
