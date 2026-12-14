# P5 修复报告：模板中心「回到对话」注入 + 画廊缩略图 404

> 日期：2026-12-02（本地）
> 环境：`@deepseek-ai/dsh@0.2.3-alpha.3`，profile `study`，端口 3180；研学数据后端 8896
> 范围：只改 `harness-poc/plugins/study-material-design`；未使用 git，未改主体仓库，未改 `dsh-image-gen`/上游包
> 浏览器：Playwright 1440×900（`playwright-cli`，无头），证据在 `shots/p5/`

---

## 0. 一页结论

| # | 问题 | 根因 | 修复 | 验证 |
|---|---|---|---|---|
| 1 | 模板中心「回到对话，交给 Agent」只切面板，不带内容 | 回调只有 `select(null)`；没有调用任何 composer 注入 API | 用宿主公开的 `conversation.input.for(scope).setDraft()` 写草稿；无当前会话时 `uiWorkspace.startSession({prompt})` | Playwright 实测：输入框出现完整提示词，未自动发送 |
| 2 | 画廊缩略图 `/plugins/dsh-image-gen/thumb` 404 | **API 版本错位**：image-gen 0.12.5 按 `dsh-attachment@0.1.7-rc.2` 构建，传 `{width,height,maxBytes}`；0.2.3-alpha.3 要求 `maxImageBytes + imageTargetBytes`，宿主抛 `INVALID_ATTACHMENT_REF`，插件把异常统一映射为 404 | 在宿主服务边界装兼容垫片，把旧字段翻译成新契约（不改插件包） | `/thumb`、`/preview` 均 `200 image/jpeg`；画廊卡片缩略图真实渲染（213×320） |
| — | typecheck / build | — | 通过 | `npm run typecheck && npm run build` |
| — | 重启 boot | — | 无 error / warning | 日志只有 shim 提示与 web 地址 |
| — | console error | — | 0 | `playwright-cli console error` → 0 |

---

## 1. 修复 1：模板提示词注入 composer

### 1.1 调研：宿主的 composer 注入机制

在上游 `deepseek-harness` 中找到两条公开路径（都不需要改宿主）：

1. **单次草稿写入** —— `packages/client/ui-conversation/src/client/contract/input.ts`
   - `ctx.conversation.input` 是 `SessionInputResolver`；
   - `input.for(actx)` 返回该会话的 `SessionInput`；
   - `SessionInput.setDraft(text)`：**替换整个草稿**（注释明确为 “programmatic writes”）；还有 `focus()` 与 `notify(level, text)`。
   - 用法示例（上游 `client-ui-forge/src/client/mount.ts:264`）：`ctx.sessions.scope(id)?.get('conversation').input.for(scope)`。
2. **新会话 + 预置草稿** —— `packages/client/ui-workspace/src/client/navigation.ts:367`
   - `uiWorkspace.startSession(workspaceId?, { prompt, whenDraftExists, agentPreset })` 打开工作区空白会话并预置草稿，**不会发送**。

因此采用真实 draft API，无需降级到「消息需确认」或剪贴板。

### 1.2 实现

- 新增 `src/client/session-focus.ts`：记住最近展示的会话 id。会话头部（`conversation.session.header` 是 session scope，标准属性含 `sessionId`）挂载时更新；左栏「最近对话」点击时也更新。切到模板页导致头部卸载时**不清空**，所以回来仍是同一会话。
- `src/client/shell.tsx:161`：`StudyTopBar` 接收 `sessionId`，`useEffect` 里 `rememberStudySession`。
- `src/client/index.tsx:54` `injectPrompt(text)`：
  1. 有当前会话 → `c.sessions.scope(id).get('conversation').input.for(scope)`；
  2. 若已有草稿则用空行追加，避免覆盖用户已输入内容；
  3. `setDraft(...)` + `input.notify('info', '模板提示词已填入输入框，确认后点发送')` + `select(null)` 回到对话 + 延时 `focus()`；
  4. scope 不存在或注入抛错 → `c.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'replace' })`。
- `src/client/pages/Templates.tsx:426` 新增 `agentPromptOf(pack)`：把物料名、`imageGenArgs.aspect_ratio`、印刷尺寸和 `pack.prompt` 组装成给 Agent 的一段话；`PromptPack` 的按钮改为调用 `onHandoff`（无回调时才退回复制）。
- `src/client/pages/index.tsx` / `client/index.tsx:123`：`study-templates` 页面注册时注入 `onHandoff: injectPrompt`。

> 取舍：选「写输入框 + 用户确认发送」，而不是自动 `conversation.send()`。任务要求用户有编辑机会，且自动发送会在用户不知情时触发付费生图。

### 1.3 验证（Playwright）

流程：模板中心 →「26 科技研学」→ 展开提示词 →「回到对话，交给 Agent」。

- 输入框 `[contenteditable=true]` 内容（摘要）：

  > 请用下面的提示词生成一张「宣传海报」设计图，生成完成后把图片展示给我。
  > 画幅：2:3；实际印刷尺寸：600 × 900 mm。
  > 提示词：为宣传海报设计一张研学活动物料画面……标题「26 科技研学」；副标题「走进未来实验室」……

- 输入框上方出现提示条「模板提示词已填入输入框，确认后点发送」。
- **没有**新增用户消息、没有触发 Agent 调用（输入框保持可编辑）。
- 另用全新浏览器上下文（`p5fresh`）复测条幅模板，注入同样成功。
- 截图：
  - `shots/p5/01-template-handoff-composer.png`（当前会话）
  - `shots/p5/02-fresh-context-handoff.png`（全新上下文 / 条幅）

---

## 2. 修复 2：画廊缩略图 `/thumb` 404

### 2.1 复现与定位

1. `curl` 直接请求 `/plugins/dsh-image-gen/thumb?w=320&ref=...` → `404 {"error":"thumbnail-unavailable"}`；`/preview` → `404 preview-unavailable`；`/image`（原图）→ `200 image/png`。
2. 说明路由已注册，404 来自插件路由内部的 `catch`，不是 harness 前缀/代理问题。
3. 读插件产物 `lib/index.js`：
   - `thumb-route.js` 的 `serveVariant` 把目标写成 `{ width, height: width, maxBytes }`（`lib/index.js:10671`），并调用 `ctx.attachments.readImageRequest`；
   - 宿主 `ImageRequestTarget`（`packages/attachment/attachment/src/types.ts:142`）要求 `{ width, height, maxImageBytes, imageTargetBytes }`；
   - `attachment-local` 的 `validateTarget` 对缺失的 `imageTargetBytes` 抛 `INVALID_ATTACHMENT_REF`，被路由 `catch` 吞掉后返回 404。
4. 用隔离 Node 直接调用编译后的 `readRequestImageFile` 复现同一 ref：

   ```
   legacy {maxBytes}      -> FAIL: INVALID_ATTACHMENT_REF Image request maxImageBytes must be a positive integer.
   fixed  {maxImageBytes} -> ok 26493 bytes image/jpeg 213×320
   ```

5. 插件 `package.json` 的 devDependencies 为 `@deepseek-ai/dsh-attachment@0.1.7-rc.2`，而运行宿主是 `0.2.3-alpha.3` —— 确认是**插件与宿主附件 API 的版本错位**，不是路径前缀或代理问题。

### 2.2 修复方式（不改插件包）

在 `plugins/study-material-design/src/index.ts` 的 host `apply()` 中，`ctx.inject(['attachments'], ...)` 给 `attachments.readImageRequest` 装一次性兼容垫片：

- 仅当目标对象带 `maxBytes` 且没有 `maxImageBytes` 时，翻译为
  `{ width, height, maxImageBytes: maxBytes, imageTargetBytes: maxBytes }`；
- 新契约调用原样透传（image-gen 未来修好后垫片自动失效，不做多余转换）；
- 用 `__studyLegacyTarget` 标记避免重复安装，返回 disposer 还原。

这同时修好 `/thumb`、`/preview` 和插件的导入预热缩略图（`import` 路由里的 `warmThumbnail`）。

### 2.3 验证

- 修复后同一 ref：`thumb 200 image/jpeg 26493 bytes`、`preview 200`，`file` 识别为 `JPEG 213x320`。
- 画廊 UI：通过「导入图片」把一张已有生成图（`image-efb583dc.png`，未调用任何付费接口）导入当前浏览器图库，卡片缩略图真实渲染：
  - 浏览器网络记录 `GET /plugins/dsh-image-gen/thumb?... => [200] OK`；
  - `<img>` 的 `naturalWidth/naturalHeight = 213/320`、`complete = true`。
- 截图：`shots/p5/03-gallery-thumb-200.png`。
- 说明：全新 Playwright 上下文的 IndexedDB 里没有历史图库记录（页面显示「暂无生图记录」），这是浏览器本地缓存为空，与缩略图无关；导入一张已有图片后即可看到服务端缩略图。

### 2.4 上游 bug（给插件维护者的 issue 级描述）

> **dsh-image-gen 0.12.5 × dsh 0.2.3-alpha.3：`/thumb` 与 `/preview` 恒 404**
>
> `lib/index.js` 的 `serveVariant` 调用 `ctx.attachments.readImageRequest(ref, { width, height: width, maxBytes })`。
> `@deepseek-ai/dsh-attachment` 在 0.2.x 把 `ImageRequestTarget` 改为 `{ width, height, maxImageBytes, imageTargetBytes }`；旧字段 `maxBytes` 不再被识别，宿主抛 `INVALID_ATTACHMENT_REF`，路由 `catch` 后返回 `404 {"error":"thumbnail-unavailable"}`（preview 同理）。
> 修复：改为 `maxImageBytes`（硬上限）与 `imageTargetBytes`（软目标），并升级 `dsh-attachment` 依赖到与宿主一致的版本；或在宿主侧做字段兼容。当前研学侧已在宿主外层加兼容垫片绕过。

---

## 3. 验收

| 项 | 结果 |
|---|---|
| `npm run typecheck` | 通过（无输出） |
| `npm run build` | 通过（`lib/index.js` 20.7 kB、`lib/client.js` 889 kB） |
| `dsh study` 重启 | 通过；boot 日志仅：shim 提示 + `dsh web: http://127.0.0.1:3180/?token=…`；`grep -ic error` = 0 |
| 修复 1 Playwright | 通过（当前会话 + 全新上下文各一次） |
| 修复 2 Playwright | 通过（`/thumb` 200，缩略图 213×320 真实渲染） |
| console error | 0（两个 Playwright 会话均 0） |
| 证据 | `shots/p5/01…03` |

---

## 4. 改动清单

| 文件 | 改动 |
|---|---|
| `plugins/study-material-design/src/client/session-focus.ts` | 新增：最近会话 id 记录 |
| `plugins/study-material-design/src/client/index.tsx` | 新增 `injectPrompt`；模板页注入 `onHandoff`；左栏打开会话时记录 id |
| `plugins/study-material-design/src/client/pages/index.tsx` | 模板页改传 `onHandoff` |
| `plugins/study-material-design/src/client/pages/Templates.tsx` | `agentPromptOf` + 按钮调用 `onHandoff`，无回调时复制兜底 |
| `plugins/study-material-design/src/client/shell.tsx` | `StudyTopBar` 读取并记录 `sessionId` |
| `plugins/study-material-design/src/index.ts` | `readImageRequest` 旧 target 兼容垫片 |
| `shots/p5/*.png` | 证据截图 |

未改：`dsh-image-gen` 包、上游 `deepseek-harness` 源码、主体仓库、任何 profile 配置。

---

## 5. 说明与遗留

1. **注入内容**：`pack.prompt` 已包含负面词（服务端组装时写入），外层只补物料名、画幅、印刷尺寸和一句生成+展示要求，避免重复堆负面词。
2. **已有草稿**：采用空行追加而非覆盖，用户已写一半的内容不会丢。
3. **新会话回退**：仅当从未展示过会话（首次使用/会话被归档）时走 `startSession(..., whenDraftExists: 'replace')`；本次 dsh-home 已有历史会话，UI 会自动恢复一个会话，因此实测覆盖的是「当前会话」分支，新会话分支由同一公开 API 承担。
4. **兼容垫片是临时方案**：`dsh-image-gen` 升级到新附件契约后，垫片对新参数原样透传，可安全保留或删除。
5. **观察（非本次范围）**：条幅模板服务端 `imageGenArgs.aspect_ratio = 21:9`，但 `prompt` 正文写「画幅 4:1」；两处不一致来自后端模板配方，建议后续统一。
6. 验证导入图片只使用本地已有文件，未产生任何生图费用。
