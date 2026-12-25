# EXP-12 双轴审查修复记录

本轮从 `25ee185` 建立 `task/exp-12-reviewrepair`。范围限于 [EXP-12](../deploy/taskspecs/exp-12-production-cutover.md) 复核发现的六项问题。验收使用本地模拟数据、临时账号、隔离浏览器和替身账单。未访问生产，未发布插件、切换调度器或产生付费调用。以下结果不增加真实评测覆盖。

## Standards

| 发现 | 处置和证据 |
| --- | --- |
| 1 费用可能外发 | `84f07b2` 将采购单价、供应商结算价与毛利金额加入内部信息拦截。修复前样张和报价均返回 200。修复后即使提交本版文字核对，PNG 及含该件的 ZIP 均返回 409，无下载头，不回显原文。付费设计要求返回 400，未生成报价。另测全角数字和分隔空格。此规则只检测文字，图中内容仍需人工核对。 |
| 2 客户端缺少逐项确认 | `0977ba3` 在仓库 0.4.12 中复用历史源码 `199c057` 的审稿控件。按项目、操作者、稿件、版次和素材绑定，文字有风险提示时单独核对，底图和标识逐一确认。清空后重选重置核对。Chromium 实测修复前未经确认即可点击，修复后逐项点击才可下载，换版或更换素材须重新确认。核对样张、打包及二次核验请求的 reviewedImages、reviewedText。浏览器拦截所有请求并提供模拟下载，另由服务端用例验证文件内容。默认和试点包固定版本不变。 |
| 3 迁移和恢复对歧义记录判定不同 | `84f07b2` 使用 SQLite json_tree 逐个对象核对解码后的键，包括项目事件、稿件、任务及复核记录。修复前同名 status 被末值覆盖，迁移返回成功。修复后重复状态、转义拼写重复的嵌套金额、重复复核回执均中止，不创建目标文件。合法的双稿三笔结果通过迁移与恢复。 |

## Spec

| 发现 | 处置和证据 |
| --- | --- |
| 1 挂载来源未进入预检 | `2b41982` 的私有 reference.mounts 保留调度器平台目录和后端 /data 及子挂载。调度器按宿主绝对路径比对，命名卷按 Compose 解析后的真实 Docker 卷名比对。仅允许原挂载。错源、错目标、错类型、只读、替换卷名、新增遮挡挂载与卷子路径均拒绝。静态预检不能证明卷中数据未变，停写后仍须重取一致快照、核验和回读。 |
| 2 历史卷允许互换名单内的镜像 | `2b41982` 的 EXP-11 清单生成器按 Docker 解析的默认 ID 和经用户、A5、租户及实例核实的试点 ID 生成授权。每行均须有 image 字段，含 hold，旧清单需重新生成，不能临时手填。预检再核对逐行绑定。代理在全局允许集之内按实例检查创建请求和实际容器镜像，互换时冷建从 201 变为 403，启动从 201 变为 404，且列表隐藏。禁用、退役及保留卷仍不可用。 |
| 3 请求未受理却附执行证据 | `84f07b2` 将未受理校验用于工作表和旧数组。保留失败凭证、提交绑定和时间。无请求却附重试、受理、交付、复核、工具调用或结算证据均拒绝。有效的未受理条目保持未完成，不造分或推算扣费。 |

## 本地验证

Node 24.15.0。只使用本地依赖与测试夹具，按项目约定另建临时 DSH_HOME。

| 命令 | 结果 |
| --- | --- |
| `python3 -B deploy/cloud/test_exp11_volumes.py`、`python3 -B deploy/cloud/test_exp12_inventory.py`、`node --test deploy/cloud/exp12-preflight.test.mjs` | 9、4、3 项通过 |
| `npm --prefix services/docker-api-proxy test`、`npm --prefix services/docker-api-proxy run typecheck` | 166 项及类型检查通过 |
| `node --test evals/experts/{pilot,pilot-readiness,pilot-preflight,prepare-pilot,serve-pilot}.test.mjs` | 分两组通过 19 和 5 项。首次预检缺工作树内 runtime 依赖，补齐后通过 |
| 在 study-mock/server 执行 `node --test test/desk-*.test.mjs` | 125 通过，3 项因未指定 PRESS_PYTHON 跳过。指定工作树 artwork-venv 的 Python 后单独运行 desk-press.test.mjs，通过 7 项，含上述 3 项 |
| `node --test deploy/cloud/exp12-recovery.test.mjs`、`python3 -B deploy/cloud/test_exp12_recovery.py` | 1、16 项通过 |
| `node --test plugins/study-planning/tests/desk-delivery.e2e.mjs` | 复用已有 Playwright 与 esbuild 测试环境，1 项通过 |
| 在 plugins/study-material-design 执行 `npm run typecheck`、`npm run build` | 类型检查与构建通过，已核对 study-lite 和实例镜像仍引用原插件 |
| `node scripts/sync-studio-core.mjs`、`git diff 25ee185 --check`、提交前 `gitleaks git --staged --no-banner --redact` | 镜像文件一致，格式检查与暂存区扫描通过 |
| `node scripts/check.mjs --changed 25ee185` | 59 项通过，新增失败、基线失败、未运行均为 0。按本轮改动检查，未执行全仓 PR 检查 |
| `node scripts/review-scope.mjs 25ee185` | 本次代码 25 条路径。同步集成分支 `37e8ad4` 后含同期改动和本记录共 31 条，未跟踪 0。学习开关与复核标签变更后重新运行 Compose 预检，4 项通过 |

旧格式清单缺少 image 与挂载证据，在新代理和预检中均不适用。切换前仍需按[控制面记录](2026-12-25-exp-12-control.md)在获准的维护窗口重新取证。上述检查未验证实际生产镜像接管、原卷在线轮换、付费模型、生产浏览器或真实项目。

## Standards 1 复审补充

Devin 在 `0bfe190` 发现「供应商结算：120元/人」「采购金额：200元」「毛利合计：3000元」仍能生成 PNG 和 ZIP。本地合成请求复现后，`a244f4c` 将业务类别与紧随其后的费用字段、同一短语内的金额分开识别。采购、供应商、进货、供货、结算、成本、毛利、净利、利润和底价涉及明确金额时禁止外发。仅讨论采购流程、结算规则或毛利分析等课程主题时，样张与审稿包要求核对该件该版文字。付费报价沿用更严格的要求，疑似内部信息也不进入报价。正常校方活动收费及师生人数可直接通过。

使用本地制版环境和模拟账单，在 study-mock/server 运行 `node --test test/desk-{bundle,paid-pilot,sample,proof,press}.test.mjs`，50 项全部通过，构建通过。复审三例即使附带人工核对，单张和整包均返回 409，模拟报价返回 400。另测每人计价、含税、全角、千分位、小数和中文金额。普通校方文本的模拟报价仅生成待确认记录，无派单或扣费。规则只覆盖可识别的文字，不能替代人工检查图片或异常措辞。

`node scripts/check.mjs --only study-mock/server` 通过 18 项，无失败、无跳过。`node scripts/review-scope.mjs 0bfe190` 共 4 条路径，未跟踪 0。同步脚本确认物料层一致，暂存区扫描无发现。
