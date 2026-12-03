# SPIKE-04 LiteLLM 网关兼容性验证（DEPLOY-PLAN.md M0，推荐 Codex）

工作目录：/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（绝对路径）。技术验证任务。

## 验证问题
1. LiteLLM Proxy 能否代理 MiniMax 文本接口（openai 兼容形态）？——读 LiteLLM 文档/MiniMax 文档，用 docker 起 litellm 容器 + 本地 mock 上游验证请求转发形态正确
2. dsh-image-gen 使用的生图接口（读 harness-poc 里 dsh-image-gen 包源码，弄清它调用的具体端点形态，含 multipart 编辑接口）能否被 LiteLLM 代理？
3. LiteLLM 虚拟密钥的限额维度：日预算/RPM/TPM 都有，**按"生图张数"限额**是否支持？不支持则设计计数 hook 的方案
4. 输出最小可用配置样例 deploy/gateway/litellm-config.example.yaml（草案即可，M2 会细化）

## 成本控制（硬约束）
- **禁止调用真实付费 API**。文本验证用本地 mock 上游（自写几十行 openai 兼容假接口）；生图验证只做"配置形态与文档证据"级别，真实生图调用留给 M2 且需项目方确认
- docker 镜像拉取可以；测完清理容器

## 交付
- harness-poc/docs/deploy/spike-04-report.md：三个问题的结论 + 配置样例 + 按张数限额的实现方案（hook 设计草案）
- task-update completed 汇报
