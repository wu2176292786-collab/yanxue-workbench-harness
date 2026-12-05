# 研学助手 persona/runtime 定稿上线报告（2026-12-05）

产品定稿：`/tmp/fixwave/persona-new.yml`（用户亲手重写）。目标：把
`plugins/study-material-design/cordis.patch.yml` 里 study 预设的 persona/
运行时配置替换为定稿，并沿用既有安全路径部署上云。

## 0. 结论

| 项 | 结果 |
|---|---|
| 配置合并 | ✅ persona / time-context / tool-skill / tool-web / compaction 与定稿逐字段一致（prefix 逐字节相同） |
| 未误删 | ✅ study 插件注册、预设元信息、默认预设、品牌/侧栏禁用项结构比对 IDENTICAL |
| YAML 语法 | ✅ `yaml` 库解析通过，改动 127 行（+119 / −8） |
| 本地提交 | ✅ `d07069a`（分支 `task/cloud-wave2`） |
| 同步服务器 | ✅ `cordis.patch.yml` md5 本地 = 服务器 = 镜像内 = `05b7abe56ea5317c3c59d9f3961bc36d` |
| 实例镜像 | ✅ `yx-harness:persona-20261205`（`sha256:5fc9b9834608…`，1.9GB），基于线上 credits 代码 + 本次配置 |
| 三实例 | ✅ wuliang / ceshi01 / ceshi02 全部 `ready`，容器 healthy，无 `docker rm` |
| ceshi01「查看配置」 | ✅ 显示 `complete: false`、`includeRuntimeContext: true`、tool-web 新参数、compaction 新参数 |
| Agent 正常 | ✅ 单轮文本回复，`工具调用 0 次`，`今日已用 0.0 积分` |
| 付费生图 | 未触发 |
| 磁盘 | 构建前回收 3.855GB 缓存；构建后再回收 3.607GB；终态根分区 84%（28G 可用） |

## 1. 合并方式与 diff 摘要

不是整文件覆盖，而是把定稿文件中的 5 个插件条目按 `preset-study.config.plugins`
的嵌套层级重排缩进后替换对应段落；其余内容原位保留。

| 段落 | 变化 |
|---|---|
| `persona.config.prefix` | 旧 4 行折叠文本（`>-`）→ 定稿九章全文（`|`，1440 字符）：身份定位 / 沟通原则 / 业务执行 / 研学业务规则 / 工具调用 / 联网与失败处理 / 积分及成本控制 / 质量控制 / 任务结束条件 |
| `persona.config.complete` | `true` → **`false`** |
| `persona.config.includeRuntimeContext` | `false` → **`true`** |
| `time-context` / `tool-skill` | 未变（仅缩进重排） |
| `tool-web.config` | 新增 `search: true`；`searchTimeoutMs` 60000 → **30000**；新增 `fetchTimeoutMs: 20000`、`searchMaxQueries: 3`、`searchMaxResults: 5`、`searchSummaryMaxChars: 600`、`fetchMaxOutputChars: 30000` |
| `compaction-basic.config` | 原无 config → 新增 `auto: true`、`compactionRetries: 1`、`maxOverflowRetries: 1` |

保留未动（结构比对结果 `IDENTICAL`）：

- `- insert:` 里的 `dsh-study-material-design` 注册（`studyApiBase: http://127.0.0.1:8896`）；
- `preset-study` 元信息（`id: study`、名称「研学设计助手」、描述、`order: 0`）；
- `agent-preset-registry.default: study`；
- `ui-brand-official` / `ui-sidebar-terminal` / `ui-sidebar-files` 的 `disabled: true`；
- tool-web 上方关于「web-app bundle 根作用域禁用 tool-web、后端 provider 由 profile
  决定」的 4 行说明注释（非配置，记录的是易踩约束，保留）。

W1 修复波曾追加的「验证墙抓取纪律」未叠加：旧 prefix 那一行已随整段替换消失，
镜像内 `grep -c "该来源有反爬验证"` = **0**；同等语义由定稿「联网与失败处理」章节
承担（「同一资料获取任务最多尝试两个来源」「已确定存在人机验证或权限限制时，
不重复访问同一来源」「不得将所有网页失败解释为反爬验证」）。

## 2. 本地校验

```text
git diff --stat: 1 file changed, 119 insertions(+), 8 deletions(-)

node (yaml 解析旧/新两版):
parse OK, top entries: 5
insert ids old/new: dsh-study-material-design,preset-study（一致）
preset meta old = new
plugin ids old/new: persona,time-context,tool-skill,tool-web,compaction（一致）
agent-preset-registry IDENTICAL
ui-brand-official IDENTICAL
ui-sidebar-terminal IDENTICAL
ui-sidebar-files IDENTICAL
material-design entry identical: true

逐字段比对定稿：
persona prefix byte-identical to user file: true
time-context equal: true
tool-skill equal: true
tool-web equal: true
compaction-basic equal: true
compaction wrapper: true
```

## 3. 同步与镜像构建

```sh
rsync -a --exclude '.git' --exclude 'node_modules' --exclude 'server/data' \
  --exclude '.env' --exclude 'dsh-home*' --exclude 'logs' --exclude 'shots' \
  --exclude 'mp-automation' ./ rockylinux:/root/yx-workbench-cloud/

docker builder prune -af          # 回收 3.855GB，根分区 26G → 29G 可用
cd /root/yx-workbench-cloud
docker build -f deploy/images/harness/Dockerfile -t yx-harness:persona-20261205 .
```

- 构建日志 `/tmp/build-harness-persona.log`（1124 行），结束
  `naming to docker.io/library/yx-harness:persona-20261205 done`。
- 镜像 `sha256:5fc9b9834608921bf5f0f372f2b617e0b3a32310c8ca47477798f932be6d4cd9`，
  created `2026-12-05T23:48:09+08:00`，1.9GB；内容 = 线上 credits-20261205 代码 +
  本次配置（仓库 HEAD `52f078e` 之上叠加 `d07069a`）。
- 三个运行容器内配置文件 md5 与本地一致，且 `includeRuntimeContext: true`、
  `fetchTimeoutMs: 20000`、`compactionRetries: 1`、`行业智能助手` 各命中 1 处。

## 4. 切换镜像与滚动重启（安全路径）

```sh
cd /root/yx-workbench-cloud/deploy/cloud
sed -i 's|^YX_INSTANCE_IMAGE=.*|YX_INSTANCE_IMAGE=yx-harness:persona-20261205|' .env
docker compose -f docker-compose.yml --env-file .env up -d --no-deps spawner
docker exec yx-cloud-spawner-1 printenv YX_INSTANCE_IMAGE   # yx-harness:persona-20261205
```

滚动：按 `services/spawner/src/auth/sessions.ts` 语义插入临时 `sessions`
（`sha256(token)`，`user_agent='persona-deploy-verify'`，2 小时过期），用
`Cookie: yx_session=…` 调 `POST /api/instances/stop` → `POST /api/instances/ensure`。
验证后临时会话已删除（`count = 0`）。

Spawner 审计（`audit_log`，UTC）：

| 时间 | 事件 | 实例 |
|---|---|---|
| 15:56:46 | `instance.stopped`（`user_requested`） | wuliang `inst_0cee9339c411d003` |
| 15:56:51 | `instance.started`（`ready`） | wuliang |
| 15:56:57 | `instance.started`（`ready`） | ceshi01 `inst_0756b77c90ca3a2c`（此前 15:25 已 idle 停止） |
| 15:57:03 | `instance.started`（`ready`） | ceshi02 `inst_04ec8cdc98f7a2a4`（此前 15:23 已 idle 停止） |

最终容器（实例 ID 与数据卷不变）：

```text
yx-inst-inst_0cee9339c411d003 | yx-harness:persona-20261205 | Up (healthy)
yx-inst-inst_0756b77c90ca3a2c | yx-harness:persona-20261205 | Up (healthy)
yx-inst-inst_04ec8cdc98f7a2a4 | yx-harness:persona-20261205 | Up (healthy)
```

启动日志三容器均为 `[entrypoint] instance ready`，无配置加载错误。

## 5. 实例内验证（ceshi01，`i-c0e4dd62c2.i.anxinban.art:9500`）

### 5.1 「查看配置」

设置 → Agent 预设 →「查看配置: 研学设计助手」，只读 YAML 逐项核对：

```yaml
- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: |
      # 身份与定位
      你是「研学实践宝」的行业智能助手。
      …
    complete: false
    includeRuntimeContext: true
- id: time-context …
- id: tool-skill …
- id: tool-web
  config:
    search: true
    fetch: true
    searchTimeoutMs: 30000
    fetchTimeoutMs: 20000
    searchMaxQueries: 3
    searchMaxResults: 5
    searchSummaryMaxChars: 600
    fetchMaxOutputChars: 30000
- id: compaction
  group: true
  isolate: { compaction: true }
  config:
    - id: compaction-basic
      config:
        auto: true
        compactionRetries: 1
        maxOverflowRetries: 1
```

截图：`docs/deploy/evidence-persona-20261205/`
`persona-config-view.png`（persona 全文开头）、`persona-config-view-flags.png`
（`complete: false` / `includeRuntimeContext: true`）、
`persona-config-view-bottom.png`（tool-web 新参数 + compaction）。

### 5.2 发消息确认 Agent 正常

新建对话（默认预设「研学设计助手」），发送：
「你好，请用两句话说明你是谁、能帮我做什么。」

回复（节选）：

> 我是「研学实践宝」的行业智能助手，专注服务研学机构的运营、销售、策划、计调与执行人员，以及带队老师。
> 我可以帮你把策划方案落成可交付的物料与成品——项目建档、模板配方出图（海报、条幅、胸牌、手册等）、研学手册 DOCX/PDF 撰写与排版，并完成素材归档……

运行指标：`已完成，用时 6 秒`；右下角 `共 20 个工具，已用 0 个，调用 0 次`；
页脚 `今日已用 0.0 积分`；本机 `数据 9.7K tok`。截图
`persona-agent-reply.png`。

### 5.3 过程中如实记录的一个现象

首次发送时第二轮失败，界面「处理失败 / 已重试模型请求（2/2）」，原因来自
LiteLLM 密钥并发限制：

```text
gateway_upstream_error yx_code=rate_limited http_status=429
litellm.RateLimitError: Rate limit exceeded for api_key … Limit type: max_parallel_requests.
Current limit: 1, Remaining: 0.
```

重发同一句话即成功（上面 5.2 的证据）。这是平台 `max_parallel_requests=1` 的
并发限流，与本次 persona 配置无关，也不是付费失败；失败轮次没有产生工具调用。

## 6. 成本与红线

- 未调用任何生图工具，未触发付费审批；本轮文本对话计入免费额度
  （`今日已用 0.0 积分`）。
- 未执行 `docker rm`（实例 ID 不变、审计只有 stopped/started、无 destroy）。
- 删除的只有构建缓存（`docker builder prune -af`，两次共 ~7.5GB），未删任何镜像；
  `yx-harness` 保留 integrate / credits / persona 三代。
- 临时验证会话已删除，无长期凭据残留。

## 7. 回滚

- **实例镜像**：`deploy/cloud/.env` 改回
  `YX_INSTANCE_IMAGE=yx-harness:credits-20261205`（该镜像仍在本机，`c8b76331c633`），
  重启 spawner；存量容器走 stop→ensure 换回，数据卷保留。
- **配置单项**：`git revert d07069a` 后按第 3 节重建镜像。
- 回滚目标里 `integrate-20261205`（`2f7e82306dbf`）也在，可回退到 W1 persona 版本。

## 8. 偏差与遗留

1. **本次切换没有新建 `.env` 备份文件**：目录内没有 `.env.bak-persona-*`。
   现存 `deploy/cloud/.env.bak-credits-20261205-225257` 记录的是「切积分镜像前」
   的状态（`YX_INSTANCE_IMAGE=yx-harness:integrate-20261205`），不是本次的直接
   上一态。实际上一态为 `credits-20261205`，已写入第 7 节回滚命令。若要补齐，
   可在 `.env` 同目录手工留一份含 `credits-20261205` 的备份。
2. **预设显示名仍是「研学设计助手」**：按合并规则只替换 persona/runtime 段落，
   预设 `name` / `description` 保留原值；定稿 prefix 内自称「行业智能助手」，
   两者不冲突，但界面上卡片标题与 Agent 自称不同。如需统一，需产品另行决定。
3. **并发限流仍在**：`max_parallel_requests=1` 会在并发或重试时给用户显示
   「请求太频繁，请稍后再试」。本次未改网关配置。
4. 服务器副本仍不是 git 仓库；以 rsync + md5/sha256 对账为准。
