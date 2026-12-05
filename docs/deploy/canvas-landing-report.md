# 生图成功但无限画布空白 — 根因与修复报告

- 日期：2026-12-05
- 仓库：`harness-poc`（分支 `task/cloud-wave2`，同步到 `main`）
- 改动面：`deploy/images/harness/patch-image-gen.mjs`（构建期补丁，不改宿主源码、不 fork npm 包）
- 被测插件：`dsh-image-gen@0.12.5`（`lib/client.js`，已确认 0.12.6 的 landing bridge / studio-view 与本版一致，上游无对应修复）
- 红线：全程未触发真实付费生图；浏览器测试使用页面内 mock 响应

## 1. 用户症状

生成成功、图片已存在（图库/预览里能看到），但右侧「无限画布」是空白；
手动点一次「无限画布」重挂载后图片才出现。在「最近生成」图库展开时生成，
或生成过程中切到预览界面，出现概率最高。

## 2. 根因

三个时序条件叠加，缺一即触发：

1. **落地队列只在画布已挂载时才接收**
   对话结果通过 `pushTlLandingsLive` 入队。原实现是
   `if (consumers.size > 0) pushTlLandings(items);`——没有挂载中的画布时，
   `items` 被**整批丢弃**。图库页展开时 StudioView 整体卸载，此时完成的
   生图结果直接丢失。
2. **最后一个消费者卸载会删掉待落项**
   卸载清理里有
   `for (const [id, item] of pending) if (item.fromConversation || item.onlyWhileCanvasOpen) pending.delete(id);`
   ——即使结果已经入队，「发送到画布」后立刻切页也会把待落项清掉。
3. **画布本身随「预览/无限画布」切换卸载**
   `StudioView` 用三元表达式渲染：
   `canvasSurface === "infinite" ? <StudioCanvasGate>…<StudioTlCanvas/>… : <div>{preview}</div>`。
   只要不在无限画布界面，tldraw 组件和它的落地消费者都不存在。生成在
   preview 界面完成时，结果只能留在队列里，等用户手动切回、重新挂载后才补落
   ——这正是「切一次无限画布就好了」的来源。

复现（修复前，浏览器实测）：

| 步骤 | 观测 |
|---|---|
| 无限画布发起生成，生成中切到预览 | `{"tldraw":false,"shapes":0,"preview":true,"generating":true}` |
| 生成在预览界面完成 | `{"mockCount":4,"tldraw":false,"shapes":0,"previewImg":true,"canvasEmpty":false}` |
| 手动切回无限画布 | 画布重挂载，随后 `{"tl":true,"shapes":1,"images":1}` |

截图：`canvas-landing-shots/01-prefix-preview-generation-done-canvas-unmounted.png`、
`02-prefix-manual-toggle-works.png`。

## 3. 修法

全部落在构建期补丁里，五个独立标记，任一锚点缺失就**构建失败**，不会产出
没有修复的镜像：

| 标记 | 作用 |
|---|---|
| `yx-landing-keep-v1` | 1) 去掉 `consumers.size > 0` 条件，始终入队；2) 卸载时不再删除 `fromConversation` / `onlyWhileCanvasOpen` 的待落项，队列只由「清空画布」清空 |
| `yx-canvas-keepalive-v2` | StudioView 挂载期间 tldraw 常驻：无限画布界面下正常布局；预览界面下改为 `position:absolute; inset:0; visibility:hidden; pointer-events:none`，DOM 与编辑器都不销毁。切回无限画布时是**同一个编辑器**，图片已在场 |
| `yx-canvas-column-pos-v1` | 给 `.dsh-ig-canvas-column` 补 `position:relative`，保证隐藏画布的 `inset:0` 相对画布列而不是整个工作台 |
| `yx-canvas-camera-guard-v1` | 隐藏状态下视口尺寸为 0 时跳过 fit/zoom，避免相机被压成极小缩放 |
| `dsh-ig:studio:model` | 既有的模型选择持久化，未改动 |

### 3.1 实现中踩到并回退的一版（如实记录）

第一版用 `display:none` 隐藏画布。DOM 虽然保住了，但 tldraw 视口尺寸变 0，
切回后相机被钳到 **5%**：

```
completion on preview: {"mock":1,"display":"none","shapes":1,"sameNode":true}
after switch back:     {"display":"flex","shapes":1,"sameNode":true,"zoomLabel":"缩放 — 5%"}
```

截图：`canvas-landing-shots/06-C1-display-none-zoom-regression.png`。因此改为
`visibility:hidden` + 真实尺寸布局，并加相机守卫；v2 实测切回后为 **86%**
（正常 fit 结果），图片在视口内。

## 4. 浏览器实测（三场景 + 补充场景）

测试环境：本机 harness 3180，`dsh-image-gen` 已应用同一补丁；页面内拦截
生图请求返回 mock 图片，**没有调用真实 provider**。每个场景都先「清空画布」，
再断言 `.tl-shape` / 图片数量。

| 场景 | 操作 | 结果（page.evaluate 原值） | 截图 |
|---|---|---|---|
| A 正常生成 | 无限画布界面发起并完成 | `{"mock":2,"shapes":1,"images":1,"keepalive":true}` | `03-A-normal-generation.png` |
| B 图库展开时生成 | 生成中切到「图库」，StudioView 整体卸载，结果在图库期间到达，再回工作台 | 生成中 `{"tl":false,"studio":false}`；结果到达 `{"mock":3}`；回来 `{"shapes":1,"images":1,"tl":true}` | `04-B-gallery-open-during-generation.png` |
| C 生成在预览界面完成 | 无限画布发起，切到预览，完成后再切回无限画布 | 完成时 `{"mock":1,"vis":"hidden","shapes":1,"sameNode":true}`；切回 `{"shapes":1,"sameNode":true,"zoom":"缩放 — 86%","shapeBox":{"x":876,"y":302,"w":329,"h":329}}` | `05-C-preview-completion-back-to-infinite.png` |
| D 落地过程中切页 | 结果到达、落地尚在进行时切到图库，再回来 | 落地中 `{"mock":4,"shapes":0}`；切走 `{"tl":false,"studio":false}`；回来 `{"shapes":1,"images":1,"tl":true}` | `07-D-switch-away-mid-landing.png` |

`sameNode:true` 说明切回后仍是同一个 tldraw 实例，不是重挂载后补落；
`vis:"hidden"` 说明预览界面下画布确实在后台挂载并完成了落地。

## 5. 云上部署（2026-12-05 已部署）

- 构建 `yx-harness:canvasfix-20261205`，重建 2 个在线用户实例
  （`inst_01ef…` 生图实测、`inst_0cee…` 管理员）与 1 个预热实例
  （`inst_a2eb…`）。三个容器内 `client.js` 均为 4,987,592 字节，五个标记
  全部命中（landing=2 / canvas=1 / column=1 / camera=1 / model=2）。
- 数据卷 `yx-tenant-<tenantId>-data` 未删除；重建后实例 `ready`，浏览器实测
  工作台与图像工作台正常加载。
- 云上只做了加载与界面切换验证，**没有触发任何真实生图**（避免付费）：
  打开图像工作台时 `[data-yx-canvas-keepalive]` 存在；切到预览后
  `{"vis":"hidden","display":"flex","tl":true}`，切回后
  `{"vis":"visible","sameNode":true}`——云端产物与本地修复一致。
- ⚠️ 部署时遇到镜像标签异常：`docker build` 后 `yx-harness:0.1.0` 在
  containerd 与旧镜像之间出现重复条目，`docker create` 仍解析到旧镜像
  （容器内文件 4,986,997 字节、无标记），而手工 `docker run` 解析到新镜像。
  本次改用显式新标签 `yx-harness:canvasfix-20261205` 并把云上
  `deploy/cloud/.env` 的 `YX_INSTANCE_IMAGE` 指到它，重建 spawner 后新实例
  全部命中。后续升级建议每次构建都用新的显式标签，避免复用 `0.1.0`。

## 6. 边界与遗留

- 本次验证用 mock 生图，不证明真实 provider 链路的图片下载/落盘；该链路已在
  2026-12-05 的云端实测中单独走通（见 `DEPLOY-RESUME.md` 上一节）。
- 补丁依赖 `dsh-image-gen@0.12.5` 的打包产物锚点；升级插件版本时构建会因
  锚点缺失而失败，需要重新核对，不会静默退回旧行为。
- 本次未改 `plugins/study-execution-canvas`（那是另一个 Agent 执行画布，
  与 tldraw 生图画布无关）。

## 7. 改动文件

| 文件 | 说明 |
|---|---|
| `deploy/images/harness/patch-image-gen.mjs` | 新增 landing/bridge 与画布常驻三组补丁 + 锚点校验 |
| `docs/deploy/canvas-landing-report.md` | 本报告 |
| `docs/deploy/canvas-landing-shots/*.png` | 修复前后与 A/B/C/D 场景截图 |
| `DEPLOY-RESUME.md` | 部署记录与旧「已知问题」条目的状态更新 |
