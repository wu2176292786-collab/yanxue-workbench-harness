# EXP-09 单实例试点契约（待交叉评审）

仅在隔离环境联验。现网运行版本差异见[预检](../../ops/2026-12-24-exp-09-preflight.md)。按独立项目服务、支持签名与定点路由的调度器、专用实例的顺序启用。不能单独给旧调度器装新镜像。回退前停目标，撤销试点配置，按原固定摘要和原卷重建，保留隔离数据。

- 调度器从可信实例记录匹配唯一账号和固定镜像摘要。试点地址 YX_INSTANCE_CANARY_STUDY_API_BASE 固定为 http://study-pilot:8896，配独立 YX_INSTANCE_CANARY_TENANT_SECRET，两项同时配置。仅签发该租户的短期令牌，续签沿用相同范围。专用服务启用 required，独立持久卷，禁止共用正式令牌签名密钥、数据源、付费供应商或失败回退。普通账号和预热池保持原配置。
- 试点镜像仅接受受控启动配置 YX_EXPERT_PILOT_BINDINGS 中的 JSON 数组，每条用 session、project、rpc、role、expert（普通组为 null）及 expires（毫秒）限定一个任务。未登记、过期、改绑均无工具权限。保留原有项目授权和工具参数校验。禁止从模型输入生成授权。
- 浏览器 GET /study/api/workspace/draft-reminders 以及 /study/api/projects/:id/planning/course-drafts 下 GET 根、suggestions、share、shared/:taskId 和 POST 根、share、rebase、discard 走工作台证明。代理检查登录、实例归属、请求来源，清除输入证明，以 study-browser-v1、租户、实例、方法、去除 /study 的路径、类型、秒时间戳、随机数和原始正文 SHA-256 签名。仅代理与服务持有证明密钥。服务核验 75 秒偏差和防重放，再查当前权限、创建者、七天到期及分享状态。无效租户返回 401，旧代理、模型或无效证明不能取得用户权限，返回 403 或不可见。save 与 suggestions 的工具提交不能代替浏览器采纳。
- 上线前需验证普通账号无法访问试点，旧服务无法接受试点令牌，平台停用与不兼容覆盖均停止放行，签名提醒和回滚均可复验。不得修改共享库或开放新的公网入口。
