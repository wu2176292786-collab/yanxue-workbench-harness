# persona-20261205 验证证据

实例：ceshi01 `inst_0756b77c90ca3a2c`（`i-c0e4dd62c2.i.anxinban.art:9500`）
镜像：`yx-harness:persona-20261205`（`sha256:5fc9b9834608…`）
时间：2026-12-05 约 15:57–16:12 UTC（滚动重启后）

## 文件

| 文件 | 内容 |
|---|---|
| `persona-config-view.png` | 设置 → Agent 预设 → 查看配置，persona 全文开头（身份与定位 / 沟通原则 / 业务执行原则） |
| `persona-config-view-flags.png` | 同一查看器滚动到 `complete: false`、`includeRuntimeContext: true`；背景页脚 `今日已用 0.0 积分` |
| `persona-config-view-bottom.png` | 同一查看器底部：tool-web 七个参数、compaction-basic 三个参数；背景 `工具调用 共 20 个工具，已用 0 个，调用 0 次` |
| `persona-agent-reply.png` | 新对话发送「你好，请用两句话说明你是谁、能帮我做什么。」后的回复、耗时 6 秒、9.7K tok、0 工具调用、0.0 积分 |

## 查看器文本（页面快照摘录，原样）

```yaml
- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: |
      # 身份与定位
      你是「研学实践宝」的行业智能助手。
      （下略，与 plugins/study-material-design/cordis.patch.yml 逐字节一致）
    complete: false
    includeRuntimeContext: true
- id: time-context
  name: '@deepseek-ai/dsh-time-context'
- id: tool-skill
  name: '@deepseek-ai/dsh-tool-skill'
- id: tool-web
  name: '@deepseek-ai/dsh-tool-web'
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
  name: cordis:group
  group: true
  isolate:
    compaction: true
  config:
    - id: compaction-basic
      name: '@deepseek-ai/dsh-compaction-basic'
      config:
        auto: true
        compactionRetries: 1
        maxOverflowRetries: 1
```

## 容器内文件校验

```text
docker exec yx-inst-inst_0756b77c90ca3a2c md5sum /opt/harness/plugins/study-material-design/cordis.patch.yml
05b7abe56ea5317c3c59d9f3961bc36d   ← 与本地仓库、服务器副本一致
grep -c "该来源有反爬验证"          → 0   （W1 旧纪律未重复叠加）
grep -c "不得将所有网页失败解释为反爬验证" → 1
```
