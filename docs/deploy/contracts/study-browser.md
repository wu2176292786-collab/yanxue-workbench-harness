# 代理签名和工具权限

阶段 1 依据 study-lite 配置、Dockerfile、同版本本机 dsh-base 0.2.3-alpha.3 的注册表及插件源码静态盘点。没有进入线上实例。租户凭据由实例管理器注入，entrypoint 会写出凭据文件。以下按每个工具能否自选目标、携带租户身份请求研学后端分类。运行时权限、所装 MCP 和实际工具可见性仍需在隔离实例复核。

|能力|工具|判断|
|---|---|---|
|命令执行|bash，pwsh（视平台）|存在任意请求能力，受沙箱和审批约束。防护以租户凭据已可用为前提|
|文件和任务|read，read_image，write，edit，apply_patch，glob，grep，job_output，job_list，job_kill|无法直接发请求。读写文件、获取子进程输出可能间接接触凭据|
|编排|skill，todo_write，get_goal，create_goal，update_goal，enter_plan_mode，exit_plan_mode，spawn_agent，list_agents，wait_agent，send_message，interrupt_agent，list_subagent_models，workflow，fork 及 PTC 组合调用|无单独租户通道，委派命令时继承上述风险。tool-agent-team 在 lite 被关掉|
|检索|yx_web_search，yx_web_fetch，MCP 资源读取与列表|网关使用独立凭据，未见自动注入研学租户身份。动态 MCP 取决于实例|
|项目和物料|study_list_materials，study_list_templates，study_fill_template，study_create_project，study_list_projects，study_get_project，study_list_assets，study_register_asset，study_complete_material|可带凭据调用限定业务接口，无通用 HTTP 参数|
|策划|study_planning_get，study_planning_suggest，study_planning_update，study_planning_get_handbook，study_planning_write_handbook，study_planning_record_artifact，study_planning_record_review|限定项目路径，可写草稿、提交候选和审查，不能签名|
|企业库|study_list_suppliers，study_get_supplier_details，study_list_supplier_services，study_get_supplier_quotes，study_match_suppliers，study_search_reference_plans，study_get_reference_plan，study_get_enterprise_profile，study_planning_add_supplier_resource，study_check_dependencies，study_import_sheet，study_import_propose_mapping|限定业务路径，缺证明时敏感读脱敏，写仅允许导入映射建议及原有策划选用|
|文稿|study_list_decks，study_inspect_slide，study_edit_slide，study_undo_slide，study_generate_deck，study_generate_proposal_deck，study_generate_handbook_deck|读策划和手册使用固定后端路径，编辑本地文件。展播写入另经代理验签|
|文档和素材|study_make_handbook_document，study_generate_manual，study_generate_document，study_rag_query，canvas_state，view_canvas，find_inspiration，generate_image，generate_images，edit_image，decompose_image_layers|各自固定生成、检索或登记服务，无通用租户转发。未实际调用生图|
|其他|agui-bridge、execution-canvas、agent-guard、radar|事件、投影、防重和页面接口，未发现新增通用请求工具|

## 运行约定

- 部署前为 Spawner 和数据后端配置相同的独立随机 YX_BROWSER_PROOF_KEY（64–128 个小写十六进制字符），绝不传入实例。需同步升级实例插件。缺少配置时不允许用户写入。A5 生图保留独立价格、试点、凭据和请求校验。
- 代理清除外部签名头，核对平台会话、租户、实例、同源浏览器和写入 Origin 后签发。签名绑定请求方法、后端路径含查询串、媒体类型、原文摘要、时间和随机数。请求体上限 21 MiB。后端以租户 JWT 核对，75 秒有效，单进程防重放。多副本前需共享防重放记录。Deck 仅传摘要到后端消费证明。
- 仅本地 NODE_ENV=development、TENANT_AUTH_MODE=off 时显式设置 YX_LOCAL_TRUST_BROWSER=1 可模拟浏览器。Deck 本地模拟还要求无租户令牌。测试进程显式启用模拟。真实生图不受此开关放宽。
- 无证明按 Agent 处理。旧审批弹窗没有绑定后端请求的证明，受保护内容改由工作台核对。确认字段用建议候选，手改章节由用户核对替换。既有用户界面可直接编辑。浏览器证明不防同源脚本或被控制的实例，不声称能证明自然人意图。
