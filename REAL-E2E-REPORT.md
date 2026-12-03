# P4 Harness 真实链路端到端验证报告

> 日期：2026-12-02 20:16–20:50（本地）
> 环境：`@deepseek-ai/dsh@0.2.3-alpha.3`，profile `study`，端口 3180；研学数据后端 8896（无生图）
> 浏览器：Playwright 1440×900（`playwright-cli -s=e2e`），证据截图在 `shots/real-e2e/`
> 被测会话：`session-f603d4a2-c87b-49da-afbf-aa55cdec1867`（标题「喀斯特研学海报生成」）
> 约束：未使用 git，未改主体仓库；只动了 `harness-poc/`

---

## 0. 一页结论

| # | 验证项 | 结果 | 关键证据 |
|---|---|---|---|
| 1 | 密钥就位（对话模型 + image-gen + 连接测试） | **通过（含 1 个配置缺口）** | 对话模型 `discoverModels` 200；image-gen 测试连接显示「连接成功」；但 Agent 默认生图 Provider 仍是未配置的 Google Gemini，且 OpenAI 兼容在「默认模型」为空时被判定为未配置 |
| 2 | image-gen 直出（Studio） | **失败** | 生成请求后 1.5s 下载阶段 `ECONNRESET / TLS`，无图片、无画廊条目（同一 Provider 20 分钟后经 Agent 成功，判断为瞬时网络故障，按成本上限未重试） |
| 3 | Agent 全链路（模板 → 提示词包 → generate_image → 对话展示） | **部分通过** | 路由正确（未调用已删除工具），`generate_image` 成功产出 1024×1536 海报并展示、进画廊；但 `study_list_templates` 因 output schema 错误连续 `INVALID_TOOL_OUTPUT`，Agent 只能自拟提示词。**已修 1 行并复测通过** |
| 4 | 手册全链路（study_generate_manual） | **通过** | 26 页 PDF / DOCX，8,177 字、13 表、3 天、6 任务、0 warning；两个文件下载 200、MIME 正确 |
| 5 | 模板中心 UI（fill → promptPackage → 发回对话） | **部分失败** | fill 与提示词包展示正常；「回到对话，交给 Agent」只切换回对话，**没有把 prompt 写进会话或输入框** |
| 6 | console error / 失败步骤 | **有 1 类真实错误** | 画廊缩略图 `/plugins/dsh-image-gen/thumb` 连续 404（原图正常）；另有测试期间 DSH 重启造成的瞬时 `ERR_CONNECTION_REFUSED` |

**成本**：成功真实生图 **1 张**（gpt-image-2.6-flare，1024×1536，默认质量）；另 **1 次** Studio 请求在上游生成后下载失败（中转站是否计费无法从宿主确认）。合计不超过 2 张。LLM 对话 4 轮（含 1 轮被中断、1 轮仅工具验证）。

---

## 1. 密钥与连接（验证项 1）

### 1.1 对话模型

- 设置 → 模型：`DeepSeek API` 未配置；`minimax-cn` 已配置（Key 显示为掩码，模型自定义为 `MiniMax-M2.7`）。
- 点「获取可用模型」→ `POST /api/llm/discoverModels` 返回 200，`ok:true`，返回 4 个模型（M2.7 / M2.7-highspeed / M3 / M3.1-Flash）。**连接正常**。
- 截图：`01-settings-model.png`

### 1.2 image-gen Provider

- 设置 → 插件 → `dsh-image-gen` → OpenAI 兼容：
  - API 地址 `https://creative.tokenfree.dev`（未带 `/v1`，插件按 `<base>/models` 探测）
  - Key **已配置**（页面回显「留空即可保留已配置的 Key」）
  - 工作台可选模型：`gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`
- 「测试连接」→ `POST /plugins/dsh-image-gen/test` → `{"ok":true}`，页面显示绿色「连接成功」。截图：`02-imagegen-config-connected.png`
- **注意 1（已处理，非密钥）**：首次两次测试均返回 `{"ok":false,"reason":"error","message":"fetch failed"}`。随后 DSH 进程被重启（见 §5 时间线），同一测试变为 `ok:true`。判断为旧进程网络栈/重启窗口问题，不是 Key 错误。
- **注意 2（配置缺口）**：`默认模型` 字段当时为空。`/plugins/dsh-image-gen/studio` 因此把 openai-compat 报为 `configured:false`，Studio 顶部显示「API 未配置」。我把 `默认模型` 填为 `gpt-image-2.6-flare` 并保存（**只改了这一项配置，未动 Key**），随后 `configured:true`。这属于产品校验逻辑缺陷：Key 已配置且勾选了可选模型，但缺省模型为空即视为未配置。
- **注意 3（默认通道错位）**：Agent 生图默认 Provider 仍是 **Google Gemini**（Key 未配置）。Agent 在用户未指定 Provider 时会先撞 Gemini，再逐个试其他未配置通道。

---

## 2. image-gen 直出（验证项 2）

配置：OpenAI 兼容 / `gpt-image-2.6-flare` / 1:1 / 标准 1024×1024 / 质量「低（快速）」/ 1 张。
Prompt：「喀斯特地貌插画背景，无文字，扁平插画风格，石灰岩峰林与地下溶洞，晨雾，柔和自然色调，留白适合叠加标题」。

证据：`03-studio-before-generate.png`

结果：**失败**。面板底部报：

```
openai-compat image download failed after 1.5s:
TypeError: fetch failed <- Error [ECONNRESET]:
Client network socket disconnected before secure TLS connection was established
```

- 磁盘无产物：`dsh-home/image-gen/` 仅有 `vault/.refs.json`；工作区 `dsh-image-gen/` 无对应时间文件。
- 画廊无条目。截图：`04-studio-generate-fail.png`
- 12 分钟后同一 Provider 经 Agent 的 `generate_image` 成功出图（§3），所以**通道本身可用**；本次是请求/下载阶段的瞬时 TLS 断连。为守住「≤2 张」成本红线，**没有重试 Studio**。

---

## 3. Agent 全链路（验证项 3，核心）

新会话（预设「研学设计助手」）发送：

> 帮我做一张「探秘喀斯特」地质研学海报。请先用 study_list_templates 找合适的海报模板，再用 study_fill_template 获取提示词包，然后按提示词包调用 generate_image 生成 1 张图（provider 用 openai-compat，model 用 gpt-image-2.6-flare）。生成后在对话里展示结果。

### 3.1 实际调用序列

`yanxue-material-design` skill → `study_list_materials` → `study_list_templates`（**连续 6 次 INVALID_TOOL_OUTPUT**）→ 用猜测 ID 调 `study_fill_template`（「找不到模板 poster / tpl-poster-01」）→ 自拟完整提示词 → `study_create_project`（`p_67e2ab43578b46d79f34`）→ `generate_image`（3 次失败：openai-compat TLS reset；Gemini/Seedream 缺 Key）→ 中断。

**路由正确性**：全程没有出现 `study_confirm_plan` / `study_generate_designs` / `study_task_status` / `study_request_review` 等已删除工具；生图只走 `generate_image`。✅

### 3.2 模板工具 bug（已修，显著标注）

`plugins/study-material-design/src/index.ts:139`：

```diff
- schema: { type: 'array', items: { type: 'object', additionalProperties: true } },
+ schema: { type: 'object', additionalProperties: true },
```

`execute` 返回 `{ total, templates }`（`api.templates()` 契约），`render` 也按 `value.total / value.templates` 读取，只有 schema 写成了数组，框架因此在渲染前直接判 `INVALID_TOOL_OUTPUT`。这是**一行明显 bug**，已按任务允许的例外修复；`npm run typecheck && npm run build` 通过，重启 DSH 后复测：

> 「只做两步，不要生成图片：调用 study_list_templates（material=poster）、再对第一个模板调 study_fill_template。」

Agent 返回 3 个海报模板（山野课堂 / 星火少年 / 26 科技研学），并对 `tpl_seed_naturalist` 成功展开提示词包（2:3、600×900mm、主视觉、色调、逐字文案、负面词）。截图：`11-template-tools-fixed.png`。
修复前证据：`05-agent-template-tool-error.png`。

### 3.3 出图与展示（20:43）

在手册生成之后，Agent 又用自拟提示词调用 `generate_image`（openai-compat / gpt-image-2.6-flare），26.5s 成功：

- 产物：`/Users/wuliang/Documents/deepseek-harness/default-workspace/dsh-image-gen/image-efb583dc.png`
- 尺寸 1024×1536（2:3），中文文字准确：「探秘喀斯特」「地质研学·溶洞探秘·岩溶地貌考察」「主办：研学实践基地」「活动日期：2026年4月」「地点：西南喀斯特地貌区」，无错字/乱码。
- 对话内结果卡片展示 ✅；画廊显示该图（gpt-image-2.6-flare，1024×1536）✅；右侧执行画布「生成设计 ✓ / 生成设计(1)」。
- 截图：`08-agent-poster-result.png`、`12-gallery-poster.png`

### 3.4 结论

- 工具路由与生图链路：**通过**（生成、对话展示、画廊）。
- 模板→提示词包链路：修复前**失败**（schema bug），修复后**通过**。
- 用户明确指定 provider/model 时能正确传参；未指定时会先撞默认的 Gemini（未配置）。

---

## 4. 手册全链路（验证项 4）

同会话发送：

> 再帮我生成一份「喀斯特 3 日研学手册」。请调用 study_generate_manual，产出 DOCX 和 PDF，内容要有真实的日程结构（3 天、上下午、知识点、安全提示），不要空壳。

Agent：加载 `yanxue-manual-writing` skill → `study_get_project` → `study_generate_manual`（约 4 分钟推理 + 生成）。

产物（`manual-demo/20261202-204109-探秘喀斯特·地质研学-3-日/`）：

| 项 | 值 |
|---|---|
| PDF | 568,790 B，`application/pdf`，26 页 |
| DOCX | 53,730 B，`application/vnd.openxmlformats-officedocument.wordprocessingml.document` |
| wordCount | 8,177 |
| tableCount | 13 |
| dayCount / taskCount | 3 / 6 |
| warnings | `[]` |
| 章节 | cover / intro / destinations / schedule / daily / tasks / safety / packing / evaluation / appendix |

下载验证（页面内 `fetch`）：两个链接均 **200**，MIME 正确。PDF 在 Chrome 阅读器打开正常（封面、目录、日程、每日、任务卡、安全、评价、附录），截图：`07-manual-pdf.png`、`09-manual-result.png`。**不是空壳**。

---

## 5. 模板中心 UI 与「发回对话」（验证项 5）

- 模板中心 12 个模板；点「使用模板 →」打开 fill 表单（活动主题/副标题/主办单位/补充要求）。
- 点「展开提示词」→ `POST /api/templates/:id/fill` 同步返回 `promptPackage`，页面展示完整 prompt、负面词、notes、印刷尺寸 600×3000mm、建议画幅 16:9。**fill 与展示正常**。
- 「回到对话，交给 Agent」：
  - 代码：`pages/index.tsx` 传入 `onBackToChat={() => select(null)}`；`PromptPack` 只调用该回调。即**只切换回对话面板**。
  - 实测：点击后回到会话，输入框为空、没有新增用户消息、Agent 未被触发。截图：`10-template-back-to-chat-empty.png`
  - **结论：链路未实现**。prompt 没有进入剪贴板之外任何会话通道（复制按钮除外）。

---

## 6. Console / 网络错误（验证项 6）

最终状态（重启后、画廊视图）：

- **真实错误 2 条（同一原因）**：`GET /plugins/dsh-image-gen/thumb?...` → **404**（含 `retry=1`）。画廊缩略图加载失败，但原图与图库数据正常。影响：画廊卡片可能显示占位/空白缩略图。
- 测试期间还出现过：
  - 两次 `ERR_CONNECTION_REFUSED`（3180）——DSH 进程在测试中途被外部重启（PID 82913 → 44248），刷新后恢复，非业务 bug。
  - DSH 重启窗口内的瞬时 `Failed to fetch` / session/create 失败。
  - 一次模板中心 500（`/study/api/workspace`，瞬时，未复现）。
- 没有未捕获的 pageerror；没有前端崩溃。

---

## 7. 问题分级

| 级别 | 问题 | 位置 | 状态 |
|---|---|---|---|
| P0 | `study_list_templates` output schema 写错（array vs `{total,templates}`），Agent 完全拿不到模板 | `plugins/study-material-design/src/index.ts:139` | **已修 1 行**，typecheck/build/复测通过 |
| P1 | Agent 默认生图 Provider 仍为未配置的 Google Gemini；未指定时会先失败 | image-gen 设置「Agent 生图默认使用」 | 未改，需产品决定是否随「已配置 Provider」自动切换 |
| P1 | 「回到对话，交给 Agent」不把 prompt 带入会话，只切面板 | `plugins/study-material-design/src/client/pages/index.tsx:8` + `Templates.tsx:448` | **已修（P5）**：写当前会话 composer 草稿，用户确认后发送；见 `P5-FIX-REPORT.md` §1 |
| P1 | Key 已配置但「默认模型」为空时，Provider 被判为未配置 | dsh-image-gen 0.12.5 | 通过填默认模型绕过，未改插件 |
| P2 | 画廊缩略图 `/thumb` 404 | dsh-image-gen 0.12.5 + 宿主 | **已修（P5）**：dsh-image-gen 按 0.1.7-rc.2 的 `{maxBytes}` 调用，0.2.3 要求 `maxImageBytes/imageTargetBytes`；宿主侧加兼容垫片，`/thumb`、`/preview` 恢复 200；见 `P5-FIX-REPORT.md` §2 |
| P2 | OpenAI 兼容通道偶发 TLS `ECONNRESET`（同一 Provider 稍后成功） | 网络/中转站 | 未改，记录 |
| P3 | 新会话顶栏仍显示上一个项目名，直到 Agent 建项目后更新 | study 外壳 | 未改，记录 |

---

## 8. 本次对环境的改动（除唯一代码修复外）

1. `plugins/study-material-design/src/index.ts`：`study_list_templates` output schema 一行（见 §3.2），已 build。
2. image-gen 设置：`OpenAI 兼容` 的 **默认模型** 填为 `gpt-image-2.6-flare`（原先为空；未改 Key、未改接口地址）。
3. 为让修复生效，重启了 DSH（`start-harness.sh`，端口 3180），当前 token 见 `/tmp/dsh-study.log`。
4. 未改研学数据后端 8896，未改主体仓库任何文件，未使用 git。

> 操作记录：设置默认模型时曾误把「接口地址」输入框写成模型名，**保存前已改回** `https://creative.tokenfree.dev`；随后的连接测试与 `studio` 状态均正常。

---

## 9. 证据索引

| 文件 | 内容 |
|---|---|
| `shots/real-e2e/00-home.png` | 工作台初始状态 |
| `01-settings-model.png` | 模型设置（minimax-cn 已配置） |
| `02-imagegen-config-connected.png` | image-gen 连接成功 |
| `03-studio-before-generate.png` | Studio 生成参数（1 张、1K、低质量） |
| `04-studio-generate-fail.png` | Studio 下载失败报错 |
| `05-agent-template-tool-error.png` | `study_list_templates` INVALID_TOOL_OUTPUT、Agent 重试 |
| `06-agent-generate-fail.png` | Agent 生图 TLS 失败 |
| `07-manual-pdf.png` | 生成的 26 页 PDF 封面 |
| `08-agent-poster-result.png` | Agent 海报结果卡片 + 执行画布 |
| `09-manual-result.png` | 手册完成消息（章节/任务/安全要点） |
| `10-template-back-to-chat-empty.png` | 「回到对话」后输入框为空、无新消息 |
| `11-template-tools-fixed.png` | 修复后模板列表 + 提示词包 |
| `12-gallery-poster.png` | 画廊中的海报（gpt-image-2.6-flare） |

---

## 10. 建议下一步（不属于本任务）

1. ~~修「回到对话」：把 `promptPackage.prompt` 写入 composer 或作为用户消息发送（当前只切面板）。~~ **已修，见 `P5-FIX-REPORT.md`。**
2. image-gen 的「已配置」判定：Key 存在且至少一个可选模型被勾选时，自动取第一个作默认模型，或明确提示「请设置默认模型」。
3. 把 Agent 默认生图 Provider 跟随第一个已配置 Provider，避免默认 Gemini 空转。
4. ~~排查 `/plugins/dsh-image-gen/thumb` 404（附件引用存在、缩略图路由未命中）。~~ **已定位并修复，见 `P5-FIX-REPORT.md` §2。**
5. 中转站 TLS 断连需要重试/超时策略（当前 1.5s 即失败，重试 2 次后放弃）。
