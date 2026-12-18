# 已入库手册出件（仅离线验证，默认不开通）

插件从同一项目、受众、策划版本、手册版本读取已核对正文。学生六章节映射到简介、行前、日程、任务、安全、评价；教师版使用带队分工、集合点名、日程、教学指导、应急、复盘，不将教案伪装成学生任务。十章规范的封面信息仅以受信主题、受众、版本作标题；研学地点详介、每日详案、附录均明确待补，不代表十章完整。复用 Office 文字段落排版，不支持复杂表格、插图、独立封面或目录。旧版独立入口及原下载路径保留，原先仅靠链接登记的历史文件不能冒充已核验新版。

## 信任边界

- 在可信渲染实例配置绝对路径 `YX_HANDBOOK_PRIVATE_KEY_FILE`（每实例独立的 Ed25519 PKCS#8 PEM），只允许渲染服务读取。不得放进浏览器、模型、公共工作目录、日志或镜像。若同进程通用命令工具可读取私钥，不能上线，须隔离签名与渲染服务。实例需有既有租户凭据及 `YX_STUDY_API_BASE`，令牌必须携带签发的 sub、inst；只在受信内网或安全连接传输。
- 后端 `YX_HANDBOOK_PUBLIC_KEYS_FILE` 指向绝对路径只读 JSON，结构为 `{租户编号:{实例编号:Ed25519 公钥 SPKI PEM}}`。不接受客户端公钥。先配置新实例公钥再切流，停旧实例后移除旧公钥；原始文件不依赖旧密钥下载。私钥泄漏要先撤映射、暂停该实例，复核已有文件。
- 后端 `YX_HANDBOOK_STORE_DIR` 指向独立持久私有卷，非静态目录，只有后端可写，多副本共享，需备份、容量告警及孤立文件保留策略。文件上限 12 MiB，内容摘要与版本写入文件名，禁止覆盖。同步读取消耗与文件大小相关，发布前做并发压测。无凭据、签名或存储不可用时，不接受新出件。
- 制作工具签名上传，再下载比对字节。运营人员从同源 `/study/api/projects/:id/planning/handbooks/:audience/files/:edition/:digest` 下载，外层必须由已登录实例网关保护；内部反代按租户持有凭据，不能裸露。受众是文件内容分区，不是学生/教师个人登录权限。上传和下载不意味着登记、审核或对外发布。登记失败可复用已验证链接及制作时的两个版本，无须重新生成。登记、审核、确认阶段重读文件；拒绝缺失、错版和摘要不符。换稿保留历史，不重用审核。
- **2026-12-18 架构更新（隔离渲染签名服务，`docs/plans/2026-12-18-handbook-verification-service.md`）**：私钥不再进入实例容器——实例插件 `study_make_handbook_document` 默认 `POST $YX_HANDBOOK_RENDER_BASE/render`（隔离服务 `services/handbook-render`，唯一持钥者：自己拉后端 `/render` 视图、自己 python-docx/LibreOffice 渲染、用 (租户,实例) 专属 Ed25519 私钥签名、上传并回读比对）。私钥只在服务容器卷 `handbook-keys`（0700）；实例只拿到服务地址 `YX_HANDBOOK_RENDER_BASE`（spawner 注入）。公钥注册表由服务原子写出到 `handbook-registry` 卷，后端只读挂载 `YX_HANDBOOK_PUBLIC_KEYS_FILE`。实例销毁时 spawner 调 `POST /admin/revoke` 吊销并移出注册表（已入库文件不受影响）。离线开发/验收路径保留：`DSH_OFFICE_PYTHON` 显式设置且 `YX_HANDBOOK_RENDER_BASE` 缺失时走旧本地渲染 + 实例私钥签名（两条路显式分叉，无隐式回退）；PPTX 手册（deck-studio）本期不走远程链路（渲染服务只做 DOCX/PDF）。
- 未覆盖跨实例网关登录、浏览器下载、Word/PowerPoint 客户端打开。

## 离线验收

在仓库根使用已安装 vendor/python/requirements.txt 的独立 Python，宿主 runtime 需安装 LibreOffice Kit 及中文字体。安装 study-manual、study-deck-studio、study-material-design、study-mock/server 依赖后执行 `DSH_OFFICE_PYTHON=/absolute/path/to/python node --test scripts/verify-study-handbook-local.mjs`。测试仅回环地址，临时密钥与项目，真实生成六份文件，经原生反代下载并解包或提取正文；不生图。其余回归见后端 planning-handbook、插件 stored-handbook 测试。
