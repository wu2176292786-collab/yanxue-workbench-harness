# 物料设计台单实例验证

本目录只用于组装隔离候选。所有操作均在本地副本完成，脚本不推送、不切换服务。正式发布前请复核生产镜像、源文件、任务及连接。本轮本地工作台包为 dsh-study-material-design 0.4.12，依赖 d1795c8 的前后端试点限制，原版为 0.4.10。

## 验证方式

- 从本仓库运行 python3 deploy/desk-pilot/backend.py /tmp/新目录。仅输出增量文件，worker 下的文件供制版服务使用，其余供后端使用。基线保留原 service.ts、prompts.ts，四个生图请求入口按后端同一套实例资格选用提示词。保留线上原有制版查询范围。用隔离副本把 test-prompts.mjs 放入后端 test 目录，使用配套 desk-pilot-fixture.mjs 运行。
- Dockerfile.pdf 用 BASE 指定已核验的后端镜像，安装 poppler-utils。构建后在无网、只读、可写临时目录的容器内运行 node deploy/desk-pilot/check-pdf.mjs /path/to/banner-8m.pdf。容器需有仓库结构中的 verifyBanner.ts、bannerSpec.ts 和 errors.ts。负对照在没有工具的基础镜像追加 --without-tools。拒绝任何未校验下载。
- python3 deploy/desk-pilot/manager.py /本地运行版管理服务副本 /tmp/新目录。仅适配 manager-sha.json 指定的三个文件，另附专用分发与校验模块。需要完整 Git 历史及本仓库的校验器版本。不可将其他分支的管理服务整目录替换上去。
- 用 bash deploy/desk-pilot/test-local.sh /本地管理服务副本 /原版.tgz /候选.tgz 复测管理服务。参数均为绝对路径，需在副本中准备好依赖、内置清单、测试、迁移及相邻的 shared、image-quota 和 gateway-front。需要 Node 24、PostgreSQL 和 Python。脚本新建临时本地数据库和副本，停库后保留测试证据。pilot-install.mjs 从已归档的启动脚本提取目录下载、安全清单及安装函数。使用真实安装代码和虚拟容器运行时，不启动实际用户容器。

## 启用条件与回退

原单账号镜像固定设置必须存在。管理服务只为指定 userId、tenantId 和 instanceId 同时匹配的正常冷启动注入专用分发令牌。YX_DESK_PILOT_TENANT、YX_DESK_PILOT_INSTANCE、YX_DESK_PILOT_SHA256 精确绑定单租户、单实例和候选包。YX_DESK_PILOT_TOKEN 为新生成的独立随机 32 字节十六进制值，不得复用平台凭据、写入日志或提交。预热池和其他用户保持原值。后端单独使用同一租户、实例限制和专用持久化 YX_DESK_DB，须使用生产身份验证与浏览器证明。YX_DESK_PRESS 仅在工具和新版制版进程确认可用时开启。

管理台新增 POST /admin/plugins/desk-pilot，管理员登录且同源，multipart 字段 action=stage、instance、sha256 和唯一文件 pilotPackage。撤回用 action=remove、相同 instance 和 sha256，不带文件。包存入管理服务专用目录，审计记录写入原审计表，不经过全局发布。常规两个上传入口都拒绝该试点版本。禁止以普通全局上传代替。若原包不再是 0.4.10、包被篡改、身份停用或绑定不符，不提供新版。私有令牌撤下前先撤包，确保目标可用原目录再次启动。

撤包不会热替换运行中的组件。先暂停设计台新操作并排空任务，关闭后端试点，撤下私有包，验证目录恢复，单独让目标重载原包，核对历史与功能。最后清除试点配置与令牌。共享服务回退须另在无活动连接与任务的窗口执行。保留新增稿件与历史制版记录。

## 0.4.14 本地收费候选

见 [单实例收费接口与停止规则](../../docs/deploy/contracts/desk-paid-pilot.md)。上文 0.4.12 保持不变。候选只在隔离副本验证。
从仓库根运行，BASE 为已冻结的试点前管理服务副本，CURRENT 为 0.4.12 离线副本，DEST 下各输出目录必须尚不存在。

```sh
python3 deploy/desk-pilot/paid-overlay.py "$CURRENT" "$DEST/manager" "$BASE"
python3 deploy/desk-pilot/paid-backend.py "$DEST/server"
bash deploy/desk-pilot/test-paid.sh "$BASE" "$STABLE_TGZ" "$TRIAL_TGZ"
(cd study-mock/server && node --test test/desk-paid*.test.mjs)
```

第一行会还原并逐字节核对 0.4.12 覆盖文件。第三行仅用独立临时数据库及本地事件流测试，不能代替线上消费回执检查。

## 0.4.15 隔离复核

沿用上文流程，管理副本还需包含冻结的 src/credits/ingest.ts。仅本地使用 test-paid.sh 启动临时数据库、独立事件流和假上游，实跑网关、费用归集和积分账本。管理端路径为 /admin/plugins/desk-review。管理服务的 YX_DESK_REVIEW_URL 只指向研学后端内部服务，不允许重定向。管理和研学后端使用独立 YX_DESK_REVIEW_TOKEN，禁止下发工作台。网关和管理服务的 YX_DESK_GATEWAY_KEY_HASH 对应试点账号当前虚拟密钥的摘要，轮换后需要重新核实。未批准上线，禁止用普通上传入口发布。
