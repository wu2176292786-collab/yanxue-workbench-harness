# 2026-12-26 物料设计台可用性修复（PR #65）正式环境部署实录

- 目标提交：`b2b4e52800a848a0814573e1ee7ffadb17d38f3d`（main，合并 PR #65；父提交 `5c919711e71a7f41e161a5a1fe100f6dcea645b1`）
- 部署完成：`2026-12-26T14:20:37Z`（服务器本地 `22:20:37 +08:00`）
- 服务器：`ubuntu@106.52.74.173`；compose 项目 `yx-cloud`，工作目录 `/root/yx-workbench-cloud/deploy/cloud`
- 发布目录（仅 root 可读）：`/var/lib/yx-exp12/desk02-b2b4e52800a8/`，证据 `cutover.log`、`release-result.json`、`before.json`、`projects.json` 及各备份归档
- 操作：用户明确指示“部署到正式环境吧”；未调用任何真实付费生图、制版或对外发送

## 1. 生产基线与构建口径

部署前运行版本为 `bug07-5c919711e71a`，源版本 `5c91971`：

| 服务 | 运行镜像 | 说明 |
|---|---|---|
| study-backend | `yx-backend:bug07-5c919711e71a` `sha256:53cb54fd9f5b669c1a0addad2fc5420481736c6f82868e645db9363f81ca561b` | `/app/src` 181 个文件 sha256 与 git `5c91971` 逐文件一致 |
| spawner | `yx-control:bug07-5c919711e71a` `sha256:49c038c4e9b0809e83469be590602c77948e5132e31f2911335aa7b9dd127d7e` | 本轮无 `services/spawner` 变更，沿用不重建 |
| 用户实例 | `yx-workbench:bug07-5c919711e71a` `sha256:5794ab0dc197390ee2faf759a1d9cb5159804692a18ab7a8f8e2bb2e689f68ce` | 镜像内 `study-material-design/lib/client.js` sha256 `2eff0f57…` 等于从 git `5c91971` 干净导出后 `npm run build` 的产物 |

`5c91971..b2b4e52` 只改 `plugins/study-material-design`（46 文件）与 `study-mock/server`（25 文件）及 CI 工作流。采用与当日此前 hotfix 相同的**最小可证明 overlay**：以当前正式镜像为母版，只替换变更树。

- workbench 新镜像：在干净导出的 `b2b4e52` 上 `npm run build` 生成 `lib/`，`COPY --chown=root:harness --chmod=0750` 到 `/opt/harness/plugins/study-material-design/lib/`。
- backend 新镜像：只 `COPY --chown=root:root` `5c91971..b2b4e52` 实际变更的 16 个 `server/src/studio/desk/*.ts`（含新增 `scenes.ts`）覆盖到 `/app/src`；运行方式仍为镜像内 `tsx src/index.ts`，无新增依赖或迁移。
- 实测 `study-mock/server/src` 在 `b2b4e52` 共 182 个文件；构建后镜像内 `/app/src` 182 个文件 sha256 全部等于 git `b2b4e52`，树摘要 `2b7cc914e0adb077f7dddb83f9bee0ea3d2c2df2cbdd766e43c30aee2eb5b93b`。

### 新镜像（本地标签保留，服务器 buildx 构建）

| 标签 | 镜像 ID | revision 标签 | 变更层 |
|---|---|---|---|
| `yx-workbench:desk02-b2b4e52800a8` | `sha256:daf51bbcf449813c613579157b5c993254983d1e0a5ebb8aac4cc99881797c24` | `b2b4e52800a848a0814573e1ee7ffadb17d38f3d` | 保留母版 33 层，新增 1 层 |
| `yx-backend:desk02-b2b4e52800a8` | `sha256:7df2c216ca0ba74db885bbe66336866cd3e58008906e36ed19776ecf4306c611` | 同上 | 保留母版 25 层，新增 1 层 |

新旧镜像仅 revision label 与新增一层不同，其余 Config 与母版层逐一相等。workbench 新 `client.js` sha256 `f2e38be3196a63ef64ba9ce1a656e77379ac86716558106d0cceac36f906174a`（2148507 字节），`index.js` 不变 `0df6f3d7…`；`node --check` 通过。镜像内 `lib/` 权限实测 `750 root:harness`。

## 2. 发布前状态与备份

- `wuliang`：`inst_6303ddd90179aec4`，`ready`，数据卷 `yx-tenant-…-data`；`admin`：`inst_cff4a783668da85a`，部署前已 `stopped` 且无容器，本轮保持停止，不额外占用实例。`exp12_t04_acceptance` 同样保持原状。
- `credit_reservations=0`；inspect 逐会话解压确认无未结束的 `turn/start`。
- 新 env 由 `/var/lib/yx-exp12/bug07-5c919711e71a/journey.env` 生成到发布目录 `journey.env`（0600）。`docker compose config` 深度对比只差 5 个镜像相关叶子：`docker-api-proxy.environment.YX_PROXY_ALLOWED_IMAGES`、`spawner.build.args.HARNESS_IMAGE`、`spawner.environment.YX_INSTANCE_IMAGE`、`spawner.environment.YX_INSTANCE_PRODUCTION_IMAGE_ID` 由旧 workbench ID 换为新 ID；`study-backend.image` 换为新 backend ID。`YX_SPAWNER_IMAGE` 保持原值。
- 容器 label 链（部署前/后一致）：`release21/docker-compose.yml`、`release21/docker-compose.exp10.yml`、`fresh267/fresh.yml`、`release21/explicit-control.yml`，均位于 `/var/lib/yx-exp12/t04-21ba051/.tmp/`；只用 `--no-deps --no-build --pull never` 更新受影响服务。

进入维护窗口、实例停止后采集并校验的备份（均在发布目录）：

| 备份 | 大小（字节） | 校验 |
|---|---|---|
| `study.tar.gz` | 1444802 | 9 个数据文件，归档成员 sha256 与源逐文件一致；文件摘要 `5b3b75aab1d67c0bb0cc51f9861a5764685569cc36ae28e7a10f2cede030551f` |
| `spawner.dump` | 201067 | `pg_dump -Fc`，`pg_restore -l` 可列出目录 |
| `wuliang-data.tar.gz` | 2718659 | 34 个跟踪文件（会话、工作区、manual）哈希逐一核对；文件摘要 `2714e5ae5a1f06cd055c4d664eb2b60949326769f1b5f80b78395ad87eb5601d` |
| `admin-data.tar.gz` | 2395639 | 15 个跟踪文件逐一核对；文件摘要 `729f62ad20a413d79cd64ec800aca47210ac6c3d9ea3e16888e4de152f1336f0` |
| `before.json` / `projects.json` | 10643 / 1058 | 发布前后逐文件哈希对照基线 |

## 3. 执行过程与一次中止的重试

1. **首次尝试（已中止，未改变运行版本）** `run-release.py apply`：通过 `lifecycle stop` 正常停止 `wuliang` 后，生产 spawner 在约 2 秒内收到真实浏览器的自动轮询请求，按现有设计自动把该用户重新拉起（旧镜像）。`deploy.py apply` 的停止态断言发现 `wuliang=booting`，立即中止，未切换任何镜像；恢复流程确认旧实例 `ready`、旧镜像继续服务。记录在 `rollout.log`。这是行为设计（按需拉起）与冷停切流的竞态，不是新版本缺陷，也不应通过改动产品行为规避。
2. **正式切换** `cutover.py`：维护窗口内仅对 spawner 的两个 Node 主进程（tsx 入口与实际服务子进程）发 `SIGSTOP`，容器不暂停、`docker exec` 可用；探针确认 8080 健康端点在 1.5 秒内不再响应。`wuliang` 的浏览器请求在窗口内短暂等待，无生产数据写入。
3. 通过 spawner 自带 `InstanceManager.stopInstance(..., release_cutover_cleanup)` 正常停止 `wuliang`；`ps -aq --filter volume=…` 确认无残留容器，DB 两个目标账号均 `stopped`，`credit_reservations=0`。完成上节备份。
4. `compose up -d --no-deps --no-build --pull never --wait study-backend`，随后同参数更新 `docker-api-proxy`、`spawner`。新 spawner 容器先于旧冻结进程被替换。`study-backend` 新容器 healthy，新链容器 env 与 `compose config` 新 env 逐键相等。
5. 新 spawner 上线后，生产实例由真实请求按需拉起（未触发兜底 `lifecycle ensure`），容器 `70e1453f6bcb…` 在约 34 秒内 `ready`/`healthy`。
6. 旧 spawner 容器及冻结进程已被 compose 替换，不存在遗留 SIGSTOP 进程。

## 4. 部署后核验（实测）

| 检查 | 结果 |
|---|---|
| `yx-cloud-study-backend-1` | 新 ID `sha256:7df2c216ca0b…`，revision `b2b4e528…`，healthy，env file 指向新发布目录 |
| `yx-cloud-spawner-1` | ID `sha256:49c038c4e9b0…` 未变（该镜像代码无本轮变更），healthy，加载新 env（实例生产镜像已指向新 workbench） |
| `yx-cloud-docker-api-proxy-1` | healthy，允许实例镜像列表已指向新 workbench ID |
| `yx-inst-inst_6303ddd90179aec4`（wuliang） | 新 ID `sha256:daf51bbcf449…`，revision `b2b4e528…`，healthy；DB `ready`，`error` 空；运行容器内 `/opt/harness/plugins/study-material-design/lib/client.js` sha256 实测 `f2e38be3…`，新 profile 软链指向新 `/opt/harness/plugins/study-material-design` |
| admin | 保持部署前 `stopped`，无容器；下次访问时 spawner 会按新 env 从新 workbench 镜像启动 |
| 数据 | `projects.json` 中 study 非 sqlite 的 8 个文件前后哈希全部一致（基线共 9 个，另 1 个为允许变化的 sqlite）；wuliang 34/34、admin 15/15 原始文件哈希不变，会话文件无新增事件（`changed_sessions=0`），工作区关联不变；数据卷挂载与权限断言通过 |
| 非目标容器 | `peers()` 快照前后一致（17 个），gateway-front、caddy、litellm、pg、redis、press、browser、a5-renderer、旧 beta 实例等未动 |
| 外部探针 | `https://app.anxinban.art:9500/` 返回 HTTP 200；实例域名根路径返回 303（正常登录/启动跳转）；新 spawner 日志显示 `wuliang` 实例恢复后 `/study/api/workspace`、项目规划建议等真实请求持续 HTTP 200 |

部署后数据库未见新的异常；`credit_reservations=0`。未运行真实付费生图或制版验证（用户约束）。

## 5. 回滚与遗留

- 旧镜像 `yx-workbench:bug07-5c919711e71a`、`yx-backend:bug07-5c919711e71a`、`yx-control:bug07-5c919711e71a` 与旧 env `/var/lib/yx-exp12/bug07-5c919711e71a/journey.env` 均保留。发布脚本具备 `deploy.py rollback`、`lifecycle ensure` 及冻结进程 `SIGCONT` 恢复路径，但本轮未实际演练回滚；若新链后续异常，按同一维护窗口流程切回旧 env 并恢复旧实例，备份在发布目录。
- PR #65 的 live 评测门槛失败已由 issue #66 记录为基线/模型漂移（main 对照同样失败），不属于本次部署内容，issue 保持打开。版本上线不代表 #66 已修复。
