# 研学执行画布第一阶段改版（2026-12-11）

分支：`feat/exec-canvas-stage-view`（基于 `fix/issue-loop-integration` 的 `6ec86f3`）。
范围：只改 `plugins/study-execution-canvas/`；未动 host 投影事件格式、后端、其他插件。未部署。

## 改了什么

**默认视图只显示阶段。** 画布默认是六个阶段节点（方案解析 → 规划物料 → 生成设计 → 质量检查 → 人工审核 → 成果交付）一条主线，每个节点一行人话摘要：`derive()` 已有的 `note` 优先（如「6/6 张已完成」「已自动检查 7/7 张」），失败/中断时显示「执行失败：一句原因」（取最后一次失败调用的错误首行）；没有任何 note 时退化为「N 次工具调用 · 重试 M 次 · 状态」。阶段状态完全复用 `model.ts` 的 `derive()`，没有另造判定。原来首列的「研学设计 Agent」节点从画布移除（其状态本来就和头部实时徽标重复）。

**点开阶段展开工具调用。** 点阶段节点：展开/收起（同一时刻只有一个阶段展开，更简单稳定的方案），同时打开检查器。正在运行/重试的阶段默认自动展开，用户手动点过之后尊重用户选择。展开后子节点排成分组框里的多行网格（第二轮改版，详见文末）：

- 同一工具的多次调用**合成一个节点**，副标题显示次数（`3 次 · 已完成`）和状态，重试用「重试 ×N」徽标，不再有失败尝试专用节点和回跳红色曲线；
- 同一物料的多张生成结果**合成一个节点**，显示张数（`2 张 · 600 × 90 mm`）与最终采用/最新成功那张的缩略图，被选为主视觉的带「已选定」徽标；没有物料归属的产出按调用批次成组（不会把不同物料捏成一个假节点）；
- 人工节点保留在所属阶段内部：人工确认物料清单（方案解析）、人工选择主视觉（生成设计）、人工审核决定（人工审核）。

**去掉了全连接连线。** 删除相邻两列 N×M 自动连线和按 retryOf 画的红色回跳边。现在只有两类边：主线相邻阶段一条链（5 条）；展开阶段到子节点分组框的一条连线（第二轮改版后不再扇出到每个子节点，见文末）。没有真实依赖数据的地方不画线。节点手柄加了上下方向（`t/b`），主线走左右、分组线走上下。回归约束写进测试：展开态边数恒为 5+1。

**用户可读名称。** 节点主标题一律用 `shared/catalog.ts` 的 `toolMeta().label` 中文业务名（全部已存在，无需补充）；内部工具名（`study_generate_designs` 等）只出现在检查器和工具调用面板里。阶段节点标题用规范中文名，`model.ts` 的 `STAGES` 标签同步改为「方案解析/规划物料/生成设计/质量检查/人工审核/成果交付」（顶部步骤条共享同一份）。

**动画与镜头。** `xc-breathe`（运行中节点呼吸）和 `xc-edge-flow`（流动边）沿用原机制：运行/等待的目标边才是 flow 态，完成为静态绿、失败为静态红；`prefers-reduced-motion` 照旧全局关闭。镜头跟随保留：自动跟随只到阶段粒度（`focusId` 现在是阶段节点 id），点小调用不再移镜头；展开/收起时用平滑 `fitView` 重取景（子节点排比主线宽，居中会裁掉两端），仍受 reduce-motion 约束。

**检查器。** 点节点的行为不变；新增 `{ kind: 'stage' }` 焦点，阶段详情里列出该阶段的状态/note、人工决定（确认清单时间、选定主视觉、审核决定）和调用清单（按工具合并，标题里带内部工具名），点清单项/产出项可下钻到单次调用或单张设计稿。质量检查阶段点开仍是原来的质量检查详情。

## 修过的一个坑

阶段节点的 class 起先叫 `stage`，和画廊「效果预览」框的 `.stage` 冲突，节点被撑成 940px 高的色块。已改名 `.xc-node.stage-node`，截图验证。

## 测试

- `npm run typecheck`、`npm test`（**50/50 通过**）、`npm run build` 全绿（插件目录）。
- 新增 `tests/graph.test.ts` 覆盖：默认只有六个阶段节点、主线恰好 5 条边；阶段名与摘要不泄露内部工具名；展开后同工具合并（次数/重试徽标）；同物料多张合并显示张数、默认展示最终采用版本；**展开态边数 = 主线 5 + 分组线 1**，没有任何边直接连到子节点、无 retry 边；子节点按行排布（同行 y 相同、行内列距一致、每行 ≤ 3、行间等距），分组框水平居中于展开阶段正下方且宽度小于主线跨度；失败阶段一句人话原因；收起后回到 6 节点；展开态 caret 标记；位置不重叠；未归属批次不误并。
- 既有 `tests/model.test.ts` 中引用旧图结构的四个用例已按新模型改写（human:kv/human:plan 只在展开后出现；`failed:generate` 节点删除后改为验证合并节点以成功收尾 + 重试徽标）。

## 截图证据（`docs/deploy/evidence-exec-canvas-stage-view/`）

预览页沿用 `scripts/preview/` 体系，用真实会话录制（`tests/fixtures/winter-ski-session.jsonl`，冬季滑雪营 13 次调用 7 张产出）+ 研学后端 mock（物料目录、任务记录、按任务尺寸出图）渲染。`scripts/preview/verify-stage-view.mjs`（Playwright，**25 项断言全过**）：

- `01-collapsed.png` — 默认视图：六个阶段节点一条主线，无子节点；
- `02-expanded.png` — 点击「生成设计」展开：浅色分组框「生成设计 · 9 项」包住 3×3 网格的合并节点（图像生成 3 次、任务进度查询 6 次、宣传海报 2 张 · 已选定…），阶段到分组框只有一条线，主线无交叉；
- `03-failed.png` — 合成失败会话：「生成设计」节点红态显示「执行失败：今日生图张数已用完，次日 00:00…」，后续阶段虚线等待；
- `04-expanded-zoom.png` — 展开态画布区域特写（自然缩放，不手动放大）：网格每行 3 个、整组居中于「生成设计」正下方，节点文字在自然缩放下清晰可读。

运行方式：`node scripts/preview/build.mjs && node scripts/preview/verify-stage-view.mjs`。原 TASK-2.4 网关文案验证（`verify.mjs`）未改动、仍可用。

## 第二轮改版（2026-12-11，同日）：子节点多行网格 + 分组框

第一轮展开后 9 个子节点横排一行，fitView 后整张图缩到文字看不清。第二轮改为：

- **多行网格**：子节点每行最多 3 个（`GROUP_MAX_COLS`，子节点 152 宽、列距 176），按行向下排；不足一整行的行在组内居中。整组水平居中于被展开阶段的正下方，分组宽度（3 列 ≈ 530px）不到主线跨度（980px）的六成，不超出主线太多。
- **分组框**：新增 `group` 节点类型，一个浅色虚线框包住全部子节点，标题为「阶段名 · N 项」；阶段到分组框只连**一条**线（展开态边数恒为 5+1），框内不画线，子节点不再有任何扇出连线。分组框点击穿透，不影响子节点交互。
- **fitView 最小缩放 0.7**：展开/收起（含初次进入就带着展开态）的自动取景 `minZoom: 0.7`，内容更宽时允许平移而不是继续缩到看不清；手动「显示全部节点」按钮不受此限。
- 9 个以上子节点自然继续向下排成更多行（行数 = ⌈N/3⌉），分组框高度随行数计算。
- 默认收起视图、失败视图、检查器、动画、prefers-reduced-motion 行为均未变。

验证：25/25 断言全过（新增断言：恰好一个分组框、分组框标题格式、边数 = 6、子节点至少 3 个行 y、自然缩放 ≥ 0.7）；`tests/graph.test.ts` 布局用例改写为行结构断言（上限列数、同行同 y、等距行距、组内居中、框包容全部子节点）。

## 第三轮改版（2026-12-11，同日）：修取景裁切 + 收紧行距

第二轮上线后截图复盘发现两个问题：展开态主线节点上边贴着画布上缘被裁、分组框底部贴下缘被裁；分组框里行间间隙（96 - 66 = 30px）偏大，整组太高。根因和修法：

- **裁切根因是 fitView + minZoom**：展开态内容宽于容器，`minZoom: 0.7` 把缩放钳住后，React Flow 的平移仍按未钳的缩放计算，内容被移出中心——竖直方向没有任何保留边距，上下贴边。修法是**自写取景**（`AgentExecutionGraph.tsx` 的 `fitGraph`）：自己从节点位置算包围盒（分组框未测居前用显式宽高兜底），缩放 = 容器尺寸减去 40px 边距后与内容之比，平移严格居中。可读性下限 0.7 仍保留：装得下时不低于 0.7；收紧行距后仍放不下的窄容器允许适度缩小（实测 900px 宽视口约 0.63，文字仍清晰可读），但**任何情况下不裁内容**。展开/收起、初次进入、「显示全部节点」按钮全部改走 `fitGraph`；收起态初次进入也从「居中跟随单节点」改为整图取景——主线六节点跨度 980px 超过容器宽，居中会把两端裁出去。
- **收紧行距与内边距**：行距 96 → 78（行高 66 + 均匀间隙 12），分组框标题区 34 → 28、底内边距 14 → 12、框 CSS padding 7/12 → 5/10，框距主线 112 → 102。节点本身尺寸和字号未动。三行网格总高 339 → 287px，常态画布（280px 高）在常规宽度下不再强制压缩放。
- **回归断言**：`verify-stage-view.mjs` 新增取景断言——默认收起、展开、收起往返、失败四个状态下，主线节点的上下左右与画布容器间都 ≥ 4px 可见边距；展开态分组框整体（含最后一行子节点）同样不被裁，相邻行距 ≤ 80px。自然缩放断言从 ≥ 0.7 放宽为 ≥ 0.6（配合「装得下时保 0.7、装不下可缩但不裁」的新规则）。

验证：31/31 断言全过；`npm run typecheck`、`npm test`（50/50）、`npm run build` 全绿。01/02/03/04 截图重新生成覆盖。

## 还没做（第二阶段）

- **失败恢复分支**：失败重试后产生岔路（失败尝试与补救尝试的关系）目前只在徽标里体现，没有分支图；
- **真实依赖**：物料产出与生图调用之间的真实对应关系（哪个调用出了哪张）没有画成依赖线，需要后端/投影补充结构化依赖数据；
- **历史回放**：按时间回放执行过程；
- 物料节点缩略图下没有独立的版本切换（检查器里有）；一个阶段很多子节点时网格继续向下排（已多行），画布内没有分页；
- 用户手动展开/收起的选择不持久（会话内有效，不跨刷新）。

## 如何部署（只写步骤，本次未执行）

1. 在云端仓库根目录同步插件路径 `plugins/study-execution-canvas`（rsync 参照既有纪律：`--exclude data/ --exclude .env --exclude .git --exclude .tools/ --exclude .workspace-state.json`，多个源加 `-R`）。
2. 重建实例镜像：`docker build -f deploy/images/harness/Dockerfile -t yx-harness:canvas-stage-20261211 .`，构建前 `df -h /` 确认磁盘 ≥ 15GB。
3. `cp -p .env .env.bak-canvas-stage` → 改 `YX_INSTANCE_IMAGE=yx-harness:canvas-stage-20261211` → `docker compose up -d spawner`。
4. 用用户会话 `POST /api/instances/stop` 再 `POST /api/instances/ensure` 滚动重建（数据卷保留），**禁止直接 docker stop 实例容器**。
5. 浏览器登录验证：右侧栏「Agent 执行流程」默认六个阶段节点；点开「生成设计」出现合并子节点；连线只有主线 + 扇出。
6. 该插件只含前端画布逻辑，无后端迁移、无网关/spawner 改动，不需要重启其他服务；如需回滚，把 `YX_INSTANCE_IMAGE` 指回上一个镜像重复第 4 步即可。

## 线上部署记录（2026-12-12）

### 部署内容

- **同步比对**：部署前逐文件 sha256 核对服务器 `/root/yx-workbench-cloud/plugins/study-execution-canvas` 与基线 `6ec86f3`——**44/44 完全一致**（无游离改动），允许覆盖。rsync 只同步该插件目录（排除 data/ .env .git .tools/ .workspace-state.json node_modules/），未动 compose、未动后端。服务器旧插件备份在 `/root/yx-backups/canvas-stage-20261212/study-execution-canvas.old`。
- **首版验证发现真实缺陷**：`study_trip_open`、`study_register_asset`、`study_map_*`、`yx_web_search`、`study_list_suppliers`、`study_complete_material` 等 trip-workflow / context-hub 工具**从未编入画布目录**（catalog.ts），第一阶段上线后它们的原始英文名直接显示在画布节点上（违反「节点标题一律中文业务名」的设计口径；预览 fixture 里没有这些工具所以本地没暴露）。修复：catalog.ts 补 13 个工具的中文名（团单读取/素材登记/地点查询/周边查询/路线查询/知识检索/网络搜索/供应商查询/物料完成登记等），`npm test` 50/50、typecheck、build 全绿。
- **镜像**：`yx-harness:canvas-stage-20261212`（首版）→ 修复后重建 **`yx-harness:canvas-stage-20261212b`**（生产最终版，amd64，BUILD EXIT 0；镜像内 client.js 确认含新中文目录）。
- **滚动**：`.env` 备份 `deploy/cloud/.env.bak-canvas-stage`，只改 `YX_INSTANCE_IMAGE` → `docker compose up -d spawner` → 用户会话 `POST /api/instances/stop` + `/api/instances/ensure`；prewarm 池 admin reclaim（数据卷全部保留，无 docker stop 实例容器）。最终 5 个实例（wuliang / prewarm / ceshi01 / ceshi02 / simtest01）全部 `yx-harness:canvas-stage-20261212b` healthy。磁盘部署前后 20G → 18G 可用。
- **保持不变**：`YX_IMAGE_QUOTA_ENABLED=0`（容器内 printenv 实测）、默认生图模型 `gpt-image-2.6-sunburst`（实例 bundle cordis.patch.yml 实测）、研学后端 `yx-study-backend:issueloop-20261211` 未动、spawner/gateway-front/litellm 镜像未动。生图验证**零消耗**（全部用既有会话取证）。

### 线上验证（真实浏览器、真实会话、无新生图）

Playwright 驱动 ceshi02 实例（i-b747ae3616），证据在 `docs/deploy/evidence-exec-canvas-stage-view/prod/`：

- **ceshi02-01-collapsed.png / ceshi02-result.json**：默认视图六个阶段一条主线，恰好 5 条边；阶段摘要全中文（「项目里有 8 行物料」「1/1 张已完成 · 重试 20 次」「请在成果展台审核」），上下边距 127/123px 无裁切；
- **ceshi02-02/03**：点开「生成设计」——浅色分组框「生成设计 · 5 项」包住两行网格（图像生成 22 次 · 操作未完成 · 重试 ×20 / 素材登记 2 次 / 批量生图 / 研学手册生成 / 手举牌 400×300mm 带缩略图），**全部中文名无内部工具名泄露**，边数恰好 6（主线 5 + 分组线 1），上下不裁；子节点点击检查器正常；
- **failed-stage-redstate.png**：真实失败会话（调研故宫……，上游 502 次日出错）「生成设计」节点红态显示「执行失败：操作未完成」，后续阶段虚线等待——一句人话、无 `[YX:` 机器码；
- 断言汇总（ceshi02-result.json 全部 true）：sixStages / edges5 / notClipped / expandedEdges6 / oneGroupBox / noInternalNames / hasMergedChildren / notClippedExpanded / inspectorClickable。
- 平台健康：spawner / gateway-front / study-backend / litellm / caddy 全部 Up，后端 `/api/health` 200；5 实例 healthy。

### 运维过程的一个弯路（如实记录）

滚动中途大量 API 请求返回 401，排查约 40 分钟（怀疑过 spawner 重启、PG 网络、caddy 转发、会话失效），最后发现是**本地 zsh 里 `$TW` 变量在命令替换里没有展开**，curl 发出的是空 cookie——与平台无关。期间实例滚动本身一直正常工作。教训记录在案。

### 临时资产处置

- 6 个运维会话（wuliang/ceshi01/ceshi02/ceshi03/simtest01 ×2，6 小时过期）已全部 `revoked_at`（DB 确认）；
- 本地令牌目录 `/tmp/yx-canvas-deploy/tokens/` 已删除；
- 三个测试实例 idle_stop_at 保持平台常规回收节奏（wuliang 实例与 prewarm 池保持运行，与部署前一致）。

### 回滚方法

`deploy/cloud/.env` 的 `YX_INSTANCE_IMAGE` 改回 `yx-harness:issueloop-20261211b`（镜像仍在服务器）→ `docker compose up -d spawner` → 各实例 stop + ensure、prewarm reclaim。`.env` 原件在 `deploy/cloud/.env.bak-canvas-stage`。

### 遗留问题

1. 「操作未完成」这句兜底文案信息量低——它是 `tool-error.ts` 的 default 映射，真实原因是上游 502（模型服务繁忙）。要让阶段摘要显示「模型服务繁忙」级的原因，需要在 tool-error 映射或调用投影里透传网关人话文案，属第二阶段范围；
2. 会话语义归属边界：trip-workflow 的工具调用现在按 catalog 的 stage 分键归入对应阶段，个别跨阶段工具（如手册生成进「生成设计」）是近似归属，如实说明；
3. 展开态在右侧栏窄宽度（约 610px）下缩放约 0.51，文字可读但偏小——这是「不裁内容」规则的正确代价，用户可手动放大或全屏；
4. 检查器的像素级内容未逐项断言（验证了可点击打开）。
