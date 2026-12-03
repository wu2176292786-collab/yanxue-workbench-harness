# SPIKE-01 精简 profile：插件裁剪与内存实测

日期：2026-12-03  
上游版本：`@deepseek-ai/dsh 0.2.3-alpha.3`  
范围：独立 worktree `spike01-profile`、独立 `DSH_HOME=/tmp/spike01/dsh-home`、测试端口 `3190`、mock LLM `8899`、研学 mock 后端 `8896`（只读）。  
红线遵守：未触碰 `3180` 生产实例与 `8896` 进程；未调用真实付费模型；未生图；测试实例用完即杀。

## 一、结论摘要

1. **本版本 `dsh-base` / `dsh-web-app` 不加载浏览器操控、电脑操控、LSP 插件。** 终端也只有 host 侧的 `terminal-controller`（UI 已由研学插件关闭），模型可见的 terminal 工具只存在于 `minimal` 预设，study 预设没有。任务卡里假设的「浏览器操控、电脑操控、LSP、终端等重工具」在当前版本不成立，不能作为主要裁剪对象。
2. **study profile 顶层共 227 行，实际启用 189 行；关闭 54 行后启用 135 行。** 其中很大一部分是浏览器端 UI 模块（node 半边很薄），真正占服务器内存的是 Node/V8 本体、会话/投影/模型栈和少数几个 host 服务。
3. **关闭 54 行后，稳态 physical footprint 从 175.0 MB 降到 129.3 MB（−26.1%），对话后从 193.7 MB 降到 155.0 MB（−20.0%），启动+对话峰值从 346.2 MB 降到 261.6 MB（−24.4%）。** 结论是：裁剪有效，但幅度中等；内存大头仍在 Node/V8 与核心会话/模型栈，不能指望靠裁插件把单实例压到几十 MB。
4. **研学主流程功能回归通过**：新建对话 → 发送消息 → 模型调用 → 工具调用（`study_list_templates` 返回 13 个模板）→ 回复 → 研学画布/品牌/侧栏加载。未走到生图。
5. **风险集中在被关闭的产品面**：Office Kit、插件管理页、Schedule/MCP/子代理等入口消失；研学业务插件、生图、模型路由、会话存储全部保留。

## 二、测量方法

### 2.1 环境隔离

| 项 | 做法 |
|---|---|
| 代码 | 本 worktree `spike01-profile`（分支 `task/spike-01`，基于 `main`） |
| 运行时 | 复用 `harness-poc/runtime`（`dsh 0.2.3-alpha.3`），只读 |
| profile | `/tmp/spike01/dsh-home/profiles/study`（基线）与 `study-lite`（草案 patch），`node_modules` 为独立副本 |
| 端口 | `3190`；每次测量前确认端口空闲，结束后 kill 并确认释放 |
| 模型 | 本地 mock OpenAI-compatible 服务 `127.0.0.1:8899`，不连 MiniMax/DeepSeek，不产生费用 |
| 研学后端 | 复用已在运行的 `8896` mock，只做 `study_list_templates` 只读调用 |
| 浏览器 | Playwright headless Chromium；只作为客户端驱动，不计入服务端内存 |

### 2.2 测量口径

- **physical footprint**：`vmmap -summary <pid>` 的 `Physical footprint`。它比 RSS 更接近真实占用；本机基线 175 MB 与 DEPLOY-PLAN 1.2 记录的 188 MB 同一量级。
- **冷启动稳态**：端口就绪后空闲 ≥120 秒再取一次（实测取 125 秒），避开启动期的模块编译/GC 平台。
- **对话后稳态**：完成一次「新建对话 → 发送 → 工具调用 → 回复」后空闲 ≥120 秒再取一次（实测取 125 秒）。
- **峰值**：`Physical footprint (peak)`。
- **RSS**：`ps -o rss=`，作为辅助参考（macOS 会把不活跃页压缩/换出，RSS 明显低于 footprint）。

> 重要观察（一次采样）：冷启动后 footprint 会在约 316 MB 维持约 1 分 45 秒，随后一次性回落到 178 MB（V8 延迟 GC/代码缓存释放）。因此「启动后 15 秒」的读数不是稳态，本报告统一取 ≥120 秒后的值，并单独记录启动峰值。

### 2.3 对话脚本

1. 打开 `http://127.0.0.1:3190/?token=…`，等待前端加载；
2. 点击「新建对话」；
3. 输入「请帮我查看有哪些研学模板可用」并回车；
4. mock 模型第一轮返回 `study_list_templates` 工具调用；
5. 工具真实请求 `8896`，返回 13 个模板；
6. mock 模型第二轮返回文本；标题生成另发一次模型请求；
7. 等待 120 秒后取内存。

## 三、内存对比

| 配置 | 冷启动稳态 footprint | 对话后稳态 footprint | 启动+对话峰值 |
|---|---:|---:|---:|
| `study`（基线） | 175.0 MB | 193.7 MB | 346.2 MB |
| `study-lite`（草案） | 129.3 MB | 155.0 MB | 261.6 MB |
| 差值 | −45.7 MB（−26.1%） | −38.7 MB（−20.0%） | −84.6 MB（−24.4%） |

RSS 辅助采样（`ps -o rss`，同一时点）：

| 配置 | 冷启动 RSS | 对话后 RSS |
|---|---:|---:|
| `study`（基线） | 58.5 MB | 22.2 MB |
| `study-lite`（草案） | 24.5 MB | 32.8 MB |

> **RSS 不可比的原因**：macOS 会把不活跃页压缩/换出，空闲后 RSS 反而下降（基线对话后 22.2 MB、lite 冷启动 24.5 MB 都是压缩后的读数）。RSS 只能说明「进程当前驻留了多少页」，不能说明真实占用；本报告以 physical footprint 为准。若部署环境用 cgroup `memory.current`，Linux 下会给出更稳定的 RSS 类指标，需在 M6/SPIKE-03 复测。

一次启动采样的 footprint 曲线（同配置，数值与最终表略有出入）：

```
15s=326.1M 30s=316.4M 45s=316.4M 60s=316.4M 75s=316.6M
90s=316.6M 105s=316.6M 120s=178.0M
```

> 解读：启动后约 2 分钟才有一次明显的 V8 延迟 GC/代码缓存释放，所以「启动 15 秒」的读数不是稳态。裁剪带来的 20–26% 是真实收益，但绝对量只有 39–46 MB 稳态、85 MB 峰值；对 10–20 用户，单机稳态约省 0.8–0.9 GB，但真正决定容器容量的是峰值和长会话增长，仍需 M6 压测。

## 四、插件审计

### 4.1 组合方式

profile 的 `cordis.yml` 是空数组，插件树完全由 bundle 的 patch 层叠加：

1. `@deepseek-ai/dsh-base` → `cordis.patch.yml`（570 行，核心运行时/会话/模型/工具/沙箱）；
2. `@deepseek-ai/dsh-web-app` → `cordis.patch.yml`（679 行）+ `presets/{standard,ptc,minimal,cordis}.patch.yml`；
3. 研学插件 4 个 + `dsh-image-gen`；
4. profile 自己的 `cordis.patch.yml`（模型、生图、web、主题）。

`dsh study --dump-config` 可复现完整组合（本报告基于该输出）。

### 4.2 任务卡点名的「重工具」核查

| 能力 | 本版本是否存在 | 证据 |
|---|---|---|
| 浏览器操控 | **否**。`dsh-client-ui-sidebar-browser` 只是桌面版侧栏浏览器标签，web profile 明确 `disabled`；没有 browser/Playwright 工具插件 | `dsh-web-app/cordis.patch.yml` 中 `ui-sidebar-browser` 的 `profileContext?.name !== 'desktop'` |
| 电脑操控 | **否**。`@deepseek-ai/dsh-computer-use` 包存在，但 base/web-app 的 patch 未引用，组合树里没有该行 | `grep computer-use` 在 base/web-app patch 无命中；`--dump-config` 无该 id |
| LSP | **否**。运行时没有 LSP 包，也没有对应 row | `runtime/node_modules/@deepseek-ai` 无 lsp 包 |
| 终端 | **仅 host API**。`terminal-controller` 加载，但 study 插件关闭了 `ui-sidebar-terminal`；模型可见的 terminal 工具只在 `minimal` 预设 | `dsh-web-app/cordis.patch.yml`、`presets/minimal.patch.yml`、`plugins/study-material-design/cordis.patch.yml` |

因此，本轮的裁剪对象不是任务卡预设的「浏览器/电脑/LSP/终端」，而是当前版本真正默认加载、研学又用不到的产品面。

### 4.3 分类

| 类别 | 代表行 | 处理 |
|---|---|---|
| 核心运行时（不可裁） | `llm`、`session`、`agent`、`agent-loop`、`tools`、`storage`、`session-persistence-jsonl`、`session-projection`、`sandbox`、`approval`、`connection`、`webserver` | 保留 |
| 模型与凭据 | `llm-pi-ai`、`llm-retry`、`authorization`、`credentials`、`deepseek-*` | 保留（`llm-pi-ai` 是研学 MiniMax 路由） |
| 研学业务 | `dsh-study-material-design`、`dsh-study-agui-bridge`、`dsh-study-manual`、`dsh-study-execution-canvas`、`preset-study` | 全部保留 |
| 生图 | `image-gen` | 保留（本轮不调用） |
| Web 搜索/抓取 | `web`、`web-search-deepseek`、`web-deepseek-api`、`web-fetch-http`、study 预设的 `tool-web` | 保留 |
| 会话 UI 核心 | `ui-chat`、`ui-conversation`、`ui-session`、`ui-sidebar*`、`ui-theme`、`locale`、`ui-settings*`（核心页） | 保留 |
| 可裁产品面 | 插件管理、MCP、Schedule、Goal、子代理/Team/Workflow/PTC、终端 API、Office Kit、OTel、推荐/行动卡/反馈、未用设置页、额外预设 | 关闭 54 行 |
| 上游/研学插件已关闭 | `tool-bash`、`tool-fs`、`tool-fs-search`、`tool-skill`（host）、`tool-web`（host）、`ui-sidebar-terminal`、`ui-sidebar-files`、`ui-brand-official` 等 | 保持关闭 |

### 4.4 本轮关闭清单（54 行）

| 组 | 行 id | 理由 |
|---|---|---|
| 插件管理/开发者界面 | `plugin-manager`、`ui-plugin-manager`、`plugin-inventory`、`harness-dev-context`、`cordis-host-runner`、`cordis-client-runner`、`ui-cordis` | 研学用户不装插件、不看 Cordis 树；减少一个可写配置面 |
| MCP | `mcp-resources`、`mcp-manager`、`mcp-account`、`ui-connector-account` | 本 deployment 不接 MCP server |
| Schedule | `schedule`、`ui-schedule` | 研学流程不依赖定时任务 |
| Goal/子代理/Workflow | `goal`、`goal-round-driver`、`subagent`、`agent-team`、`tool-agent-team`、`subagent-spawn-in-process`、`subagent-fork-in-process`、`subagent-model-selection-settings`、`ptc-runtime`、`ui-agent-team`、`ui-subagent`、`ui-workflow-run`、`ui-goal`、`ui-plan`、`ui-trajectory` | study 预设没有这些工具；关闭注册表与 UI |
| 终端/本机集成 | `terminal-controller`、`open-in-app`、`ui-open-in-app`、`ui-file-actions`、`shared-texture` | Web 端用户用不到；缩小攻击面 |
| Office Kit | `office-kit`、`skill-office` | 手册由 `study-manual` 自带 LibreOffice Kit 生成，不经过该行 |
| 遥测 | `otel`、`session-telemetry-otel` | 用户实例不向外部上报 |
| 推荐/反馈 | `action-cards`、`client-ui-action-cards`、`creation-recommendations`、`client-ui-creation-recommendations`、`plugin-recommendations`、`client-ui-plugin-recommendations`、`message-feedback`、`ui-message-feedback` | 与研学主流程无关的社交产品面 |
| 未用设置页/入口 | `ui-settings-shell`、`ui-settings-agent-loop`、`ui-settings-subagent`、`ui-settings-web-search`、`ui-settings-session-log`、`entry-customization` | 保留模型/账号/通用设置即可 |
| 额外预设 | `preset-standard`、`preset-ptc`、`preset-minimal`、`preset-cordis` | 只保留 `preset-study` |

## 五、功能回归

| 步骤 | 基线 | study-lite | 证据 |
|---|---|---|---|
| 首页/品牌/侧栏加载 | 通过 | 通过，0 console error | `docs/deploy/spike-01-shots/` |
| 新建对话 | 通过 | 通过 | 截图/文本 |
| 模型调用（mock） | 通过 | 通过（mock req 11–13） | mock 日志 |
| 工具调用 `study_list_templates` | 通过，返回 13 个模板 | 通过，返回 13 个模板 | 截图 |
| 工具结果回传模型并回复 | 通过 | 通过 | 截图 |
| 研学画布/执行状态页加载 | 通过 | 通过 | 截图 |
| 插件页「已安装插件」 | 通过（7 个 · 全部运行中） | 通过（7 个 · 全部运行中） | 截图/文本 |
| 生图 | 未测试（红线） | 未测试 | — |

## 六、风险与限制

| 风险 | 影响 | 处理建议 |
|---|---|---|
| 关闭 `office-kit` | 右侧文档预览若需直接渲染 Office 文件可能降级；`study-manual` 自带 LibreOffice Kit 不受影响 | TASK-1.1 用 DOCX/PDF 手册实测预览；不行就改回 `office-kit` |
| 关闭 `plugin-manager` / `ui-plugin-manager` | 用户不能自助安装/禁用插件 | 多用户部署本来就不应让终端用户改实例组合；管理动作走 Spawner |
| 只保留 `preset-study` | 模型/预设选择器只剩研学预设 | 符合产品定位；如要保留调试预设，改回 `preset-standard` |
| 关闭 MCP/Schedule/子代理 | 这些入口从 UI 消失 | 研学流程不需要；未来若接 MCP 再逐项打开 |
| 关闭 OTel | 失去反馈遥测 | 用户实例不应向外部上报；需要运维指标时另接 |
| UI 模块裁剪对服务器内存影响有限 | 大部分 UI 行是浏览器端代码，node 半边很薄 | 本轮 20–26% 的收益更可能来自 host 侧（office-kit/subagent/ptc/mcp/schedule/otel）；要进一步压缩，需对 host 行做逐组消融 |
| macOS 数据不能直接外推 Linux/gVisor | 容器运行时与页管理不同 | 以 M6 压测和 SPIKE-03 的 Linux 数据为准 |
| 未测长会话/多会话 | 内存会随会话历史增长 | TASK-1.4 端到端回归时补长会话样本 |

## 七、TASK-1.1 的输入

- profile 骨架：`deploy/profiles/study-lite/`（`package.json`、`cordis.yml`、`cordis.patch.yml`、`pnpm-workspace.yaml`、`README.md`）。
- 需要改造：模型 `baseURL` → LiteLLM；`apiKeyEnv` → 每用户虚拟密钥；生图 baseURL → 网关；重试上限；默认浅色/中文；`link:` 依赖换成镜像路径；`study-manual` 的 python/hostRuntime 路径。
- 不建议回退的裁剪：研学 4 插件、`image-gen`、`llm-pi-ai`、会话/投影/存储、web 工具、附件上传、右侧文档预览。

## 八、复现

```sh
# 1) 准备独立 home（示例）
mkdir -p /tmp/spike01/dsh-home/profiles
cp -a deploy/profiles/study-lite /tmp/spike01/dsh-home/profiles/study-lite
# node_modules 可从现有 study profile 复制，或 pnpm install

# 2) mock 模型（不产生费用）
node docs/deploy/spike-01/mock-llm.mjs   # 127.0.0.1:8899

# 3) 启动（3190，不碰 3180）
DSH_HOME=/tmp/spike01/dsh-home MOCK_API_KEY=dummy \
  runtime/node_modules/.bin/dsh study-lite \
  --patch docs/deploy/spike-01/mock-llm.patch.yml --port 3190 --no-open

# 4) 浏览器打开日志里的 ?token=...，新建对话并发送：
#    请帮我查看有哪些研学模板可用
# 5) 空闲 ≥120s 后：
vmmap -summary <pid> | grep "Physical footprint"
```

## 九、遗留

- 未验证真实生图链路（红线）。
- 未验证 Linux/gVisor 下的内存与 node-pty/bwrap 行为（SPIKE-03）。
- 未做 10–20 用户并发容量测算（M6）。
- 未测长会话内存增长与多会话并存。
