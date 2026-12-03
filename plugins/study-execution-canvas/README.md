# dsh-study-execution-canvas

研学实践宝右侧「生成工作区」：Agent 执行画布。只替换右侧栏里研学业务插件那个标签页的内容，左侧导航、中间对话、输入框、模型选择和 Harness 会话机制都不动。

## 安装与注册

```sh
DSH_HOME=harness-poc/dsh-home dsh plugin --profile study add link:$PWD/plugins/study-execution-canvas
```

- Host 插件 `dsh-study-execution-canvas`：由 `cordis.patch.yml` 插入 profile，配置项 `followupMaxChars`。
- Client 插件：由 `package.json` 的 `dsh.client` 自动发现，在 `sidebar.right.pane.tab` 上用同一个 key（`dsh-study-material-design/project-panel`）、优先级 `-200` 渲染。卸载本插件后，研学业务插件原来的视图自动恢复。
- 上游 Harness 源码改动：0。

## 数据从哪里来

| 画布上的内容 | 来源 |
|---|---|
| 工具调用、审批、轮次、人工决定 | Harness 会话日志 → Session Projection `studyExecution`（`src/shared/fold.ts` 纯折叠）。客户端用 `useProjection('studyExecution')` 拿快照和变更。刷新、断线、服务重启后由会话日志重放恢复。 |
| 工具清单（含未调用的） | `GET /study-canvas/tools?sessionId=`：`ctx.tools.getAll(agent)`，即当前会话模型可见的工具 |
| 生成的图片 | dsh-image-gen 的附件：工具结果里的 presentation data → `ctx.uiConversation.imageUrl()`；旧的研学后端任务：`/study/api/tasks/:id` 和 `/study/files/...` |
| 项目事实、物料清单、物料尺寸、模板 | 研学数据后端（`/study/api/projects/:id`、`/materials`、`/templates`） |
| 质量检查 | 浏览器实际执行：图片能否解码、印刷 PDF 能否下载、画面比例是否和请求一致。其余检查项标「未检查」 |
| 暂停 / 恢复 | 暂停 = 会话作用域 `conversation.cancel()`（和输入框停止按钮同一路径）；恢复、重新生成、修改、审核 = `POST /study-canvas/followup`，以用户消息交给该会话的 Agent |

## 事件映射（研学内部 ExecutionEvent，不是 Harness 官方事件名）

| Harness 会话事件 | ExecutionEvent | 说明 |
|---|---|---|
| `turn/start`（第一轮） | `workflow.started` | |
| `turn/start`（之后） | `run.started`；上一轮被中断时再加 `task.resumed` | runId = 轮次号 |
| `turn/end` reason `completed` | `run.completed` | |
| `turn/end` reason `interrupted` / `cancelled` / `aborted` | `task.paused` | 未结束的调用标为 interrupted |
| `turn/end` 其他 | `run.failed` | |
| `tool/call` | `tool.started` | 输入摘要、物料、模板/尺寸等少量参数 |
| `approval/asked` | `approval.requested` | 调用转为「待审批」 |
| `approval/decided` | `approval.resolved` | 拒绝 → 调用状态 denied |
| `tool/result` | `tool.completed` / `tool.failed` | `isError` 或 `error` 字段判定失败 |
| `tool/result` 带研学任务或 dsh-image-gen 附件 | `artifact.created` | taskIds = 任务号或附件号 |
| `user/message`（研学卡片 / 成果展台发出的固定文案） | `approval.resolved`（plan_confirmed / key_visual_selected / review_approved / review_revise） | |

每条事件带 `eventId`（会话号:seq）、`sequence`（会话 seq）、`tenantId`（单租户验证版固定 `local`）、`projectId`、`sessionId`、`runId`、`taskIds`、`toolCallId`、`toolName`、`status`、`timestamp`、`inputSummary`、`outputSummary`、`materialIds`、`error`。

- **去重、顺序**：按会话 seq 折叠，seq 不大于已处理位置的事件直接忽略。
- **增量**：无关事件返回原状态引用，不触发客户端更新。
- **重放、服务端权威**：投影只在 Host 计算，客户端只读。
- **内存上限**：调用 200 条、事件 400 条、轮次 100 条。
- **脱敏**：摘要统一经过 `sanitize`：去掉 `sk-` 密钥、Bearer 令牌、URL 里的 token/key、手机号和身份证号，并截断长度。

## 测试

```sh
npm test        # fold / model / graph：10 项，使用真实会话日志夹具
npm run typecheck
npm run build
```

## 已知限制

- 界面文案直接写在组件里，没有走 Harness 的 locale 词典。
- 物料归类：图片前有模板展开时按模板归类；没有模板时按提示词里的物料名或别名、按请求画幅推断，推断出的会标「按提示词归类」或「按请求画幅归类」；都对不上的显示「设计稿」。
- 质量检查只做浏览器能验证的几项；文字识别、出血安全区、主视觉相似度都没有接入，明确标「未检查」。
- 「全屏」是在工作区内最大化（按 Esc 退出），不是浏览器原生全屏。
