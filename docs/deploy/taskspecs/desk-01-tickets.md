# DESK-01 · 物料设计台开发与验收任务

依据 [DESK-01 首版规格](desk-01-material-flow.md) 和 [PR #62](https://github.com/wu2176292786-collab/yanxue-workbench-harness/pull/62) 拆分。集成分支 `integration/desk-01` 从规格提交 `5635d1f` 建立。产品对照基线为 v0.4.19。下表保留拆分时的标签与依赖关系。最新进度见下文「集成与验收记录」。

| 任务 | 标签 | 前置条件 | 验收编号 |
| --- | --- | --- | --- |
| D1 服务端批量试排、保存与回执恢复 | `ready-for-agent` | 与 D2 先核对共享契约，之后并行 | T01–T05 |
| D2 客户端清单、试排与分批起稿 | `ready-for-agent` | 与 D1 并行，联调使用 D1 回执和 D3 能力判断 | T01–T05 |
| D3 交付能力、校方确认与原工作台往返 | `ready-for-agent` | 可独立开始 | T06、T07、T09、T10、T11 |
| D4 项目总览、续作、资料复核与窄屏 | `ready-for-agent` | D2、D3 | T05、T08、T11、T12 |
| D5 集成浏览器验收与新旧对照 | `ready-for-agent` | D1–D4 集成后验收，可提前准备夹具和基线截图 | T01–T12 |

## D1 · 服务端批量试排、保存与回执恢复

负责 `study-mock/server` 设计台接口及相关测试。与 D2 核对来源行、版本、试排所用字段、批次标识和回执查询。新增跨模块契约先在 [contracts](../contracts/) 登记评审，兼容旧客户端。

- 每批仅新增 1 至 4 件。试排不建稿、不收费、不提交制版。单件、整套和重开使用一致的排版与授权素材。
- 保存时复核操作者、项目、修订、简报、来源行、方向与素材。任何一行失败均不写入该批。丢失响应后能查原批回执，重复请求不增稿，后批失败保留前批。撤销不得覆盖后续版本。

## D2 · 客户端清单、试排与分批起稿

负责 `plugins/study-material-design` 的准备、试排、单件补做与批次操作。区分建议、提议、已确认、已关联与另做项，展示冲突来源、缺项、印量和交付范围。不得擅自确认、拆批或替换规格。

- 120 人示例可一屏比较四件实物比例预览，放大核对长校名、方向版本与实际生效字段。只有能忠实重现的排版可以保存。更换方向或简报后保留选择并提示重新试排。
- 显式确认新增范围。五件可先选四件，刷新后核实原批并恢复余项。结果未知时不自动重提。保留单件入口、换风格对比和安全撤销。

## D3 · 交付能力、校方确认与原工作台往返

负责设计台交付、审稿确认与图像工作台衔接。服务端仅按需补充只读能力和权限校验，向 D2、D4 提供一致判断。

- 区分未开放、不支持、未知、异常和条件不足。12 米需求不替换成标准条幅。只计实际可下载的印刷件。审稿包 PNG 有版本与禁止送印标记，120 份胸牌仅一款母版。留档 CSV 只列有效终稿，不含图片。
- 必填字段常驻，错误可聚焦且保留输入，仅当前合格版本可锁定。撤权后禁止写入或取件，下载不自动登记交付。
- 全员模式隐藏模拟费用及试点购买入口。按真实回执显示接单状态，往返原工作台保留原稿与未保存内容。

## D4 · 项目总览、续作、资料复核与窄屏

负责设计台总览、导航、草稿恢复、事实变更和响应式交互。优先打开指定任务，否则按规格排序、按稿去重，仅突出一项本人可执行的操作。返回恢复定位、筛选与缩放。切换项目或账号时隔离预览与草稿，恢复前核验归属。

将 4 月 12 日改为 4 月 19 日，逐件对照新旧值和稿上实际值。绑定、手改、含字稿分别处理，无关稿保持原状。受影响锁定稿退出有效交付，支持重开、重审和提醒已交付收件方。断网返回、只读和 390 像素宽屏幕下任务可定位，键盘可达主操作与错误，整页无横向溢出。

## D5 · 集成浏览器验收与新旧对照

复用 `plugins/study-planning/tests/material-acceptance.e2e.mjs` 等浏览器场景，从隔离的物料设计台页面执行规格 T01–T12。相同模拟项目、角色、视口和缩放分别采集基线与集成版脱敏截图。核对实际下载的 PNG、CSV 和异常恢复结果。仅在丢包、权限变化与版本冲突需要精确控制时用接口夹具补测。

逐项记录运行命令、结果、证据路径、失败或跳过原因。T01–T12 全部通过方可判定首版验收通过。跨项目泄露、误收费、不可恢复的覆盖或审稿件误作印刷件均阻断发布。S01–S04、生产部署和真实付费调用不属本次范围。

## 验证与交接

使用 Node 24、临时 `DSH_HOME`、独立端口与模拟模型，保留 3180、8896。各任务使用独立工作树，在仓库根目录按变更范围执行以下检查，记录实际基准、提交、剩余事项与验证结果。

```sh
node scripts/check.mjs --only study-mock/server             # D1，D3 涉及服务端时同跑
node scripts/check.mjs --only plugins/study-material-design # D2–D4
node --test plugins/study-planning/tests/material-acceptance.e2e.mjs # D5 既有回归
node scripts/review-scope.mjs 5635d1f
node scripts/check.mjs --changed 5635d1f
gitleaks git --staged --no-banner --redact                 # 每次提交前
node scripts/check.mjs --install                           # 集成提 PR 前
```

## 集成与验收记录

### 2026-12-26 · D1–D5 提交映射

[实现 PR #63](https://github.com/wu2176292786-collab/yanxue-workbench-harness/pull/63) 以 `main` 为目标。下列提交均已进入 `integration/desk-01`，首轮审查修复与复测见本页末尾，尚未合入主干或部署。任务卡在 `6be1872` 登记。保留原提交历史，提交标题未带 ID 的开发及同步提交一并归入下列 DESK-01 子任务。

| 子任务 | 开发与同步提交 | 集成提交 | 已覆盖的行为 |
| --- | --- | --- | --- |
| D1 | `361bb56`、`d1eb1a1` | `906253f` | 试排、整批写入、协作冲突和本人回执。服务端用例见 `study-mock/server/test/desk-starter.test.mjs` |
| D2 | `aa361d5`、`696429d`、`ddace59`、`9cc54eb`、`fc37feb`、`c5bdb38`、`dcee255`、`770912e` | `e30d0bc`、`1f3c582` | 浏览器夹具、来源与印量、单件补做、预览和分批保存 |
| D3 | `c2fd265`、`d6e6d04`、`ea037c7`、`8354540`、`21748a4`、`0d30729` | `3b06006`、`08efade`、`a8434d6` | 制版能力、校方确认、下载、实际交付与原工作台往返 |
| D4 | `31e191d` 首次入口、`e8e576a` 总览与复核、`3587403` 同步 D3、`cdaad7f` 续作与草稿、`abc2571` 同步基线、`9fd1a5b` 键盘与窄屏、`e9ceb0a` 补齐旧测试弹窗参数 | `a8434d6`、`9bb378e`、`a558a58` | 按件定位、恢复筛选和缩放、改期逐件处理、窄屏键盘与旧版交付回归 |
| D5 | `a3882aa`、`7614560` | `b6f239a`、`2dba36c` | 新旧对照、实际文件、授权撤销、断网恢复、跨版撤销 |

### T01–T12 首轮隔离浏览器证据

`5635d1f` 与 `9bb378e` 使用同一模拟项目「沿着海河读天津」，阳光小学、120 人、2027 年 4 月 12 日。新旧截图按项目所有者、1440 × 960 和 390 × 844、100% 缩放配对。长校名单独使用 1440 × 1240。证据随本地交付目录 `物料设计台DESK-01验收/` 提供，含 `基线记录.md`、`新旧对照与验收报告.md`、`集成浏览器验收.log` 及 `SHA256SUMS.txt`，不将下载件写入仓库。

下表记录首轮 30 项已通过用例的实测范围。证据中的用例名称对应 `plugins/study-material-design/tests/desk-<名称>.e2e.mjs`。图号对应 `改版前/`、`集成版/` 内的文件名前缀，09–11 与 T04 专项图仅有集成版。超出这些用例的审查发现单列跟进。

| 任务 | 首轮实测 | 证据 |
| --- | --- | --- |
| T01 | 四件免费预览可放大，离开后项目未新增稿件或订单 | preparation、flow，图 03–04 |
| T02 | 缺人数时印量留空，提议未自动批准，证书可另做，冲突日期并列展示来源 | preparation、resume |
| T03 | 首批四件连点丢包后刷新仅一批，余一件发生冲突后仍可重新试排 | preparation |
| T04 | 简报变化后保留选择，长校名与标识位置、比例可比对。跨端字体一致性另验 | flow、resume，`T04-试排.png`、`T04-重开审稿.png`、`T04-下载审稿.png` |
| T05 | 单件补做可恢复筛选与缩放，切换项目隔离草稿。四件套版后手改一件，撤销仅恢复三件 | preparation、overview、resume，图 05–06 |
| T06 | 返回原稿保留未保存文字，隐藏模拟购买入口，区分待发送与已接单 | delivery、resume |
| T07 | 凭据和时间错误可定位并保留输入，阻断意见未处理不能锁定，副本不沿用旧凭据 | delivery，图 07 |
| T08 | 改期至 4 月 19 日，绑定、手改和含字稿分别处理，旧终稿移出有效清单，无日期稿未改写 | overview，图 10–11 |
| T09 | ZIP 内四张 V1 PNG 含禁止送印标记，胸牌 120 份仅一款母版，CSV 仅列有效终稿海报 | flow、delivery，`集成版/物料审稿包.zip`、`集成版/审稿清单.csv`、`集成版/定稿清单.csv` |
| T10 | 制版关闭、未知或异常时提示不同，12 米需求不替换为标准条幅 | preparation、delivery，图 08 |
| T11 | 只读写入与取件返回 403，移除成员后原链接返回 404，传输中撤权终止下载，下载不自动登记交付 | access、delivery |
| T12 | 断网后恢复原稿且仅成功保存一次，390 像素总览无整页横向溢出，键盘可定位待办和错误 | resume、overview，图 01–02、09 |

### 历次验证与待办

| 版本 | 本地结果 | GitHub Actions |
| --- | --- | --- |
| `3b06006` | 初次全仓检查中断，无完整报告 | [首次检查](https://github.com/wu2176292786-collab/yanxue-workbench-harness/actions/runs/51913156950) 的 check 和 spawner-db 均因路由登记行号失配失败 |
| `b6f239a` | 全仓通过 70 项，失败 2 项，未跳过。故障为 FinalPanel 的 TS2352、pgparity-catalog 行号失配 | 未单独推送 |
| `a8434d6` | 合入 `0d30729` 后，上述两项单独复测通过 | [第二次检查](https://github.com/wu2176292786-collab/yanxue-workbench-harness/actions/runs/51914363181) 中 spawner-db 通过，browser 因旧交付测试未传弹窗参数超时，check 随下一次推送取消 |
| `9bb378e` 至 `a558a58` | 全仓检查启动于 `9bb378e`，执行中只合入独立浏览器测试夹具 `e9ceb0a`。72 项通过，0 失败、0 跳过。集成浏览器 30 项通过。旧回归在修正夹具后 2 项通过，详见 `旧夹具修正前.log` 与 `原有物料回归.log` | [第三次检查](https://github.com/wu2176292786-collab/yanxue-workbench-harness/actions/runs/51914863768)中 check、spawner-db、manual-layout、browser、compose 和 secrets 六项均通过 |

[本次 live](https://github.com/wu2176292786-collab/yanxue-workbench-harness/actions/runs/51914863749/job/160508280276) 与 [主干此前的定时检查](https://github.com/wu2176292786-collab/yanxue-workbench-harness/actions/runs/51861979781/job/160338847869) 都在模型密钥检查阶段报告 `MINIMAX_CN_API_KEY` 未配置。真实模型评测未运行，不能据此判断模型表现。未调整工作流或密钥配置。

### 审查后复测

审查修复后，`95a82de` 的隔离浏览器验收 34/34 通过，原有物料回归 2/2 通过，均无跳过。已复核 8 组脱敏新旧截图和实际下载件。物料插件单测 202/202 通过，类型检查与构建均通过。额外验证涵盖当前账号降为只读、学生人数待核准、超长胸牌活动行、缺少字形、撤销逐件说明及改期后单件取件限制。

最终全仓检查和 GitHub Actions 的结果随 [PR #63](https://github.com/wu2176292786-collab/yanxue-workbench-harness/pull/63) 更新。待主干合并与发布另行登记。未执行真实模型评测、付费任务、在线制版或真人试用。

### 浏览器与全仓复现

按 [贡献指南](https://github.com/wu2176292786-collab/yanxue-workbench-harness/blob/integration/desk-01/CONTRIBUTING.md) 配好 Node 24、两个 Python 3.12 环境、字体、中文 OCR 数据和 Playwright Chromium。在独立工作树 `../desk-01-material-flow` 检出 `5635d1f`，提前安装基线依赖和字库，构建基线物料插件。系统 Chrome 可用 `PLAYWRIGHT_EXECUTABLE_PATH` 指定。以下命令在集成工作树根目录执行。

```sh
export DSH_HOME="$(mktemp -d)" DESK_EVIDENCE="$(mktemp -d)"
export DSH_OFFICE_PYTHON="$PWD/.tools/office-venv/bin/python"
export PRESS_PYTHON="$PWD/.tools/artwork-venv/bin/python"
unset YX_TEST_DATABASE_URL DATABASE_URL DESK_BASELINE_ROOT
node scripts/review-scope.mjs d23602a
git diff --check d23602a...HEAD
gitleaks git --no-banner --redact --log-opts='d23602a..HEAD'
node scripts/check.mjs --install --json "$DESK_EVIDENCE/check-result.json"
(cd plugins/study-material-design && npm run build)
DESK_BASELINE_ROOT="$PWD/../desk-01-material-flow" node --test plugins/study-material-design/tests/desk-flow.e2e.mjs
node --test --test-concurrency=2 plugins/study-material-design/tests/desk-*.e2e.mjs
(cd plugins/study-planning && node --test tests/material-acceptance.e2e.mjs tests/desk-delivery.e2e.mjs)
```

### 审查修复对照

审查范围为 `d23602a…a558a58`，编号按两份原始报告各自的顺序排列。修复提交 `b4fd0c2` 与 `022572a` 合入 `2819543`，`2f637bb` 在无浏览器会话时沿用常规读取，集成分支同步至 `95a82de`。下表中服务端测试位于 `study-mock/server/test/`。

| 审查项 | 处理方式 | 提交或记录 | 对照用例与证据 |
| --- | --- | --- | --- |
| Standards 1 · P1 | 原批回执使用只读查询，方向缓存为空时也不触发模型 | `b4fd0c2`、`2f637bb` | T03、`desk-directions.test.mjs` 的调用次数断言 |
| Standards 2 · P1 | 复用编辑校验，提示超限行，整批不写入 | `b4fd0c2` | T04 preparation |
| Standards 3 · P2 | 降为只读时关闭试排、禁用重试，允许核实原批 | `b4fd0c2` | T11 access |
| Standards 4 · 交接 | 两份任务卡补齐验收记录、证据和历史提交映射 | 本次 DESK-01 交接 | 本节及 D1–D5 提交表 |
| Standards 5 · 建议 | 清单、总览和送审共用待核准字段规则，按学生数印制的胸牌单独核准 | `b4fd0c2` | T02 overview |
| Standards 6 · 建议 | 按角色编码判断权限，中文角色名仅作显示 | `b4fd0c2` | `NextTask.tsx` 与 T11 access |
| Spec 1 · P1 | 隐藏已失效稿的下载按钮，单件取件和下载后校验均拦截旧稿 | `b4fd0c2` | T08 overview、`desk-facts.test.mjs`、`desk-sample.test.mjs` |
| Spec 2 · P1 | 新稿两端用同一套字形，缺字提示调整，保留旧稿规则 | `022572a` | T04 flow 标题墨迹对照、preparation 缺字测试 |
| Spec 3 · P2 | 超长校名与活动合并后超过 200 字时不创建无法续存的胸牌 | `b4fd0c2` | T04 preparation 第三件超长活动行 |
| Spec 4 · P2 | 当前账号权限变化后不再发送保存或重试 | `b4fd0c2` | T11 access 的保存请求计数 |
| Spec 5 · P2 | 确认撤销前逐件列出可恢复版本和跳过原因 | `b4fd0c2` | T05 resume |
