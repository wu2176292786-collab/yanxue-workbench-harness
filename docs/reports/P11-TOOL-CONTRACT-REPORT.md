# P11 报告：修复 Agent-工具契约脱节（模板槽位 + 手册校验）

工作区：`harness-poc/`（未修改 `upstream/`）
分支：`task/p11-tool-contract`
服务：`http://127.0.0.1:3180`（已重启）、研学数据后端 `http://127.0.0.1:8896`（已重启）
状态：两个插件与后端 `tsc --noEmit` 通过；`npm run build` 通过；后端模板测试 11/11 通过。

## 0. 摘要

两个失败都不是模型"不会写"，而是**模型看不到工具契约**：

1. `study_list_templates` 的 `render` 只回了 id / 标题 / 物料 / 主题 / 风格，**没有槽位 key**。模型只能按界面语义猜（`slogan`），猜错后 `study_fill_template` 只回一句"模板没有槽位「slogan」"，不告诉它有哪些 key，于是它继续猜中文标签（「标题」），连错两次，最后退化成只传 `prompt`，把默认文案和用户文案拼成互相矛盾的提示词。
2. `study_generate_manual` 的说明里没有最小结构契约；`yanxue-manual-writing` 技能虽然加载成功，但结构示例埋在长文第八节。模型第一次漏掉 `meta`、把 `selfCheck` 写成 `[评价项, 等级]` 元组；第二次又把 `daily / tasks / safety / packing` 嵌进了 `intro.objectives`，校验**静默丢弃**这些章节后仍然成功，产出一份 3 页 692 字的空壳。

修复原则：**契约写进模型每次都看得到的地方（工具 description / render / 校验错误），并对 Flash 模型可预测的近似写法做无歧义归一化**，而不是只把错误变严格。

## 1. 真实失败复盘

证据来自 `dsh-home/sessions/.../session-799f4f5f-.../session.v4.jsonl.zstd`（2026-12-03 02:00 的实测会话）。

### 1.1 模板槽位

实际调用序列：

```
study_list_templates({material:"banner"})
  → 共 2 个模板：
    - tpl_seed_long-march · 重走长征路（banner · 红色教育 / 现代东方）
    - tpl_seed_wetland-banner · 湿地观鸟（...）        ← 没有槽位信息
study_fill_template({templateId:"tpl_seed_long-march",
  textSlots:{slogan:"法脉津门 薪火相传", title:"法脉津门", subtitle:"..."}})
  → Error: 模板没有槽位「slogan」
study_fill_template({templateId:"tpl_seed_long-march",
  textSlots:{标题:"...", 副标题:"..."}})
  → Error: 模板没有槽位「标题」
```

两次报错都没有给出可用 key。之后模型改为只传 `prompt`，结果提示词里同时出现默认文案「重走长征路 奋进新征程」和补充要求「主标语替换为…」，语义冲突。

种子数据核对（`study-mock/server/src/templates/seed.ts`）：

- `tpl_seed_long-march`（条幅）：`title`（标签「标语」）、`org`；
- `tpl_seed_red-poster`（海报）：`title`、`subtitle`、`org`、`date`。

两个模板都没有 `slogan`，且业务上不需要新增：条幅的主文案本来就是 `title`，只是界面标签叫「标语」。**问题在 key 不可见，不在种子数据缺字段**，因此没有改种子槽位。

### 1.2 手册字段

同一会话里的三次调用：

| 次数 | 实际 payload | 校验结果 |
| --- | --- | --- |
| 1 | 没有 `meta`（标题只在 cover）；`evaluation.selfCheck` 是 `[["课前准备", ["优秀：…"]]]` | 失败：`meta 缺少 meta 对象`、`meta.title 不能为空`、8 条 `selfCheck[i].item 不能为空` |
| 2 | 结构同上（模型只改动了少量文字） | 同样失败 |
| 3 | 有 `meta`，但把 `destinations/schedule/daily/tasks/safety/packing/evaluation/appendix` 全塞进了 `intro.objectives` | **成功**，但只渲染 cover/intro，3 页 692 字 |

技能确实加载成功（会话里能看到 `yanxue-manual-writing` 的完整内容），所以不是"技能没进上下文"，而是结构示例不够靠前、错误信息不指导、以及未知字段被静默忽略。

## 2. 修复内容

### 2.1 模板工具（`plugins/study-material-design`）

| 位置 | 修改 |
| --- | --- |
| `src/index.ts:106` `slotLines()` | `study_list_templates` 的 render 逐个模板输出槽位：`title「标题」默认「山野课堂」，≤18 字；org「主办单位」可留空，≤24 字`。明确标注"textSlots 只能用下面列出的英文 key"。 |
| `src/index.ts:237` | description 写明：填模板前必须先看槽位清单，禁止臆造（点名 `slogan`）。 |
| `src/index.ts:258` | fill 的 description 与 `textSlots` 参数说明写明 key 来源；未传槽位沿用默认文案。 |
| `src/index.ts:270` | fill 执行前先 `GET /api/templates/:id`，把传入 key 与模板槽位比对；未知 key 直接抛出 `模板「星火少年」没有槽位「slogan」。可用槽位：title（标题）、subtitle（副标题）…`，并提示按可用槽位重试。 |
| `src/study-api.ts:173` | 新增 `StudyApi.template(id)`。 |
| `src/index.ts:332` | **顺带修一个真实契约 bug**：`study_list_projects` 声明 `output.schema.type='array'`，实际返回 `{projects,total}`，宿主每次都报 `tool "study_list_projects" returned invalid output: "value" must be an array`（实测手册会话里就出现了一次）。改为 `type:'object'`；render 同步补上 description 承诺的主题和「物料 N 项」，避免模型为了看物料数量再逐个 `study_get_project`。 |

后端（`study-mock/server/src/templates/model.ts:359`）同步把未知槽位错误改为 `模板没有槽位「slogan」，可用槽位：title（标语）、org（主办单位）`，让所有 HTTP 调用方都能自愈。

技能 `plugins/study-material-design/skills/yanxue-material-design/SKILL.md` 第 4 步补上"只用清单里的 key，不要用界面标签或通用猜测"。

### 2.2 手册工具（`plugins/study-manual`）

1. **工具 description 直接写最小契约**（`src/index.ts:134`）：`manual.meta` 必需且 `meta.title` 非空；十章与 `meta` 平级，不得嵌进 `intro.objectives`；`evaluation.selfCheck` 必须是对象数组，不能写元组/字符串。参数说明也给出最小合法结构 `{"meta":{"title":"…"}}`。
2. **技能开头新增「零、最小骨架」**（`references/yanxue-manual-guide.md:10`）：一屏内给出顶层骨架和三个高频错误（漏 meta、selfCheck 简写、章节嵌进 intro.objectives）。
3. **校验错误按字段给"应该怎么填"**（`src/manual-schema.ts:179`）：`Issue` 增加 `hint`，错误消息形如
   `meta 缺少 meta 对象——manual.meta 是必需对象，最小写法 {"meta":{"title":"…"}}…`
   覆盖 meta / meta.title / selfCheck[i].item / destinations[i].name / tasks[i].title / 日程行 / 每日环节 / 联系人。
4. **对 Flash 可预测的近似写法做无歧义归一化**（不静默丢数据）：
   - `liftLooseMeta()`（`manual-schema.ts:318`）：`title/organization/dateRange…` 直接写在 `manual` 顶层时归入 `meta`；
   - `liftMisnestedChapters()`（`:338`）：章节被写进 `intro.objectives` 时提升到顶层；
   - `selfCheck` 的 `"字符串"` 或 `[评价项, 等级]` 元组归一化为 `{item, levels}`。
   每项归一化都会进入 `warnings`，返回给模型。
5. **防止"截断的成功"**（`manual-schema.ts:564`）：只有 meta、没有任何章节内容的 payload 现在会报错，避免生成 1 页空文档。
6. **内容完整性提示**（`:582`）：正文不足 5000 字、或缺 `tasks/safety/evaluation` 时返回 warning，并显示在工具结果里（`src/index.ts:150`），让 Agent 能如实告知用户，而不是把 4 章 2496 字说成"正式手册"。

章节仍然可缺省（保持原契约），新增的只是 warning；只有"完全没有任何章节"和类型错误才是 error。

## 3. 验证

### 3.1 静态检查与构建

```sh
cd plugins/study-manual && npx tsc --noEmit && npm run build
cd plugins/study-material-design && npx tsc --noEmit && npm run build
cd study-mock/server && npx tsc -p tsconfig.json --noEmit
cd study-mock/server && node --test --test-concurrency=1 test/templates.test.mjs
```

结果：三个 typecheck 全部 exit 0，两个插件 build 成功，模板测试 `tests 11 / pass 11 / fail 0`。测试里新增断言：未知槽位错误必须包含可用 key（`可用槽位：title（标题）`）。

### 3.2 用真实失败 payload 回归 schema

把会话里的原始 payload 直接喂给 `validateManual`：

| 输入 | 修复后结果 |
| --- | --- |
| 原第 1 次（无 meta + selfCheck 元组 + 部分章节嵌在 objectives） | 仍按预期失败，但只剩 2 条可操作错误（`meta`、`meta.title`），每条都带修复指引；元组 selfCheck 已归一化 |
| 原第 3 次（章节全嵌在 `intro.objectives`） | 成功：10 章齐全、5684 字、4 张任务卡，warnings 说明自动提升 |
| 原第 1 次 + 补一个 `meta.title` | 成功：10 章、5490 字 |
| 只有 meta、无任何章节 | 明确报错，不再产出空壳 |

### 3.3 真实链路（重启 3180 后）

**场景 A：用模板做一张海报**

提示词：`用模板做一张海报…先调用模板工具展开提示词并把填好的每个槽位告诉我，暂时不要生成图片，也不要创建项目。`

结果：**一次成功**。`study_list_templates` 返回的每个模板都带槽位清单；`study_fill_template` 直接使用 `title / subtitle / org / date` 四个真实 key，无任何槽位错误。模型在回答里逐项列出槽位、字数与上限（13/16、8/24、7/24、11/20），并主动说明"模板只有 4 个槽位"。没有生图、没有建项目。

**场景 B：生成一份研学手册**

提示词：`帮我生成一份正式的研学手册…要有封面、活动简介、目的地、日程、每日课程、任务卡、安全、行前准备、评价和附录。最后把 DOCX 和 PDF 给我下载。`

- 第 1 次 `study_generate_manual`：失败，错误消息已经变成字段级指引（`meta 缺少 meta 对象——…最小写法 {"meta":{"title":"…"}}`），不再是只报"缺少 meta"。
- 第 2 次（模型自行重试）：**成功**，产出 DOCX + PDF，7 页、约 2496 字、4 章（cover/intro/destinations/schedule）。
- 结论：**契约错误在 2 轮内自愈**；但 Flash 仍会漏章节（缺 tasks/safety/evaluation），这是内容能力问题，不是 schema 问题。最终代码已对这种情况返回 warning，并在结果里展示。

**场景 C：`study_list_projects`**

手册会话里模型主动调用了一次，修复前报 `invalid output: "value" must be an array`。重启后单独开一轮对话：`列出最近的研学项目，简单说说哪个还在推进`，`study_list_projects` 返回 200 且模型正常读到项目列表（随后按需调用 `study_get_project`），不再出现 invalid output。

### 3.4 重启与 HTTP 端到端

- 8896：`kill` 旧进程后用 `./start-mock.sh` 重启；`/api/templates/.../fill` 传 `slogan` 返回 `可用槽位：title（标语）、org（主办单位）`。
- 3180：`kill` 后用 `./start-harness.sh` 重启；`/study-manual/api/health` 返回 `toolRegistered:true`、`skillRegistered:true`、`outputDir` 正常。
- 直接 POST `/study-manual/api/generate`（不经过模型）验证最终构建：
  - **把 `meta` 摊平到 `manual` 顶层 → 200**，生成 `20261203-021230-p11-loose-meta`：7 页、DOCX/PDF 均落盘，warnings 明确写出
    `检测到 title、subtitle、organization、dateRange、location、audience、headcount、theme、version 写在 manual 顶层，已归入 manual.meta`，
    同时给出「正文约 2496 字，少于规范的 5000–12000 字」和「缺少核心章节：tasks、safety、evaluation」。
  - **只有 meta → 400 `invalid_manual`**：`manual 除 meta 外没有任何章节内容…`，不再产出空文档。
  - 标准 `meta` 结构已在活链路第 2 次调用中成功生成（同一份内容，7 页 2496 字）。
  - 最终一次重启后再次检查 `/study-manual/api/health`：`toolRegistered:true`、`skillRegistered:true`。

## 4. 未解决与风险

1. **Flash 首次仍可能漏 `meta`**。工具说明 + 技能骨架 + 错误指引三层都到位后，实测第 1 次仍漏；第 2 次才改对。已用 `liftLooseMeta` 兜住"摊平 meta"这一种写法，但"完全没写标题"无法猜测，仍需要一轮重试。这属于模型能力瓶颈，不建议再放宽校验。
2. **内容偏薄**。成功的手册 7 页 2496 字、只有 4 章，达不到技能要求的 5000–12000 字。已改为 warning 展示，是否重新生成由 Agent/用户决定；没有强行把字数设为 error，避免小体量研学手册无法交付。
3. **模板槽位语义**。种子模板沿用通用 key（`title/subtitle/org/date`），没有为条幅新增 `slogan`：条幅的"标语"就是 `title`，新增会与既有数据/界面重复。修复选择把 key 暴露给模型，而不是改业务数据。
4. **`lib/` 是构建产物**（`.gitignore` 已忽略）。部署/重启 3180 前必须重新 `npm run build` 两个插件，否则运行的是旧代码。

## 5. 改动文件

```
plugins/study-material-design/src/index.ts
plugins/study-material-design/src/study-api.ts
plugins/study-material-design/skills/yanxue-material-design/SKILL.md
plugins/study-manual/src/index.ts
plugins/study-manual/src/manual-schema.ts
plugins/study-manual/references/yanxue-manual-guide.md
study-mock/server/src/templates/model.ts
study-mock/server/test/templates.test.mjs
```
