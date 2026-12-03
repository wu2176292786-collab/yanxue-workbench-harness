# SPIKE-02 Harness 认证方式验证（DEPLOY-PLAN.md M0，推荐 Devin）

工作目录：/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（绝对路径）。这是技术验证任务，产出报告与最小 demo，不改生产配置。

## 背景
多用户架构里 Spawner 要代用户持有实例 token 并代为认证，用户浏览器地址栏不能出现 token。需验证 harness（@deepseek-ai/dsh 0.2.3-alpha.3）的认证机制可行性。

## 验证问题
1. host-authentication-token 能否在启动时**固定指定**（env/CLI/配置文件）？还是每次随机生成？读 dsh 源码（runtime/node_modules/@deepseek-ai/dsh/lib/）找答案
2. token 的传递方式：Cookie / Header / 查询参数，哪些被接受？WebSocket 连接的认证怎么处理？
3. 反向代理（如 nginx/caddy/node http-proxy）能否在转发时注入 token 完成代认证？WebSocket 是否需要额外处理？
4. 产出一个**最小代理 demo**：node 写几十行代理，浏览器访问 http://localhost:PROXY_PORT/（无 token）→ 代理注入认证 → 正常看到 harness UI 且 WebSocket 通畅。demo 放 harness-poc/docs/deploy/spike-02-demo/
5. 实验用独立端口（如 3190+），**绝不动 3180 的生产实例**，绝不动 dsh-home 的正式 profile

## 交付
- 验证报告 harness-poc/docs/deploy/spike-02-report.md：三个问题的明确结论 + demo 使用说明 + 对 Spawner 设计的建议（token 注入点、WebSocket 注意项）
- 若发现 token 无法固定或无法代认证，给出备选方案（一次性登录链接换 Cookie 等）
- task-update completed 汇报
