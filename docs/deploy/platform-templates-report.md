# 完工报告：平台级模板共享层 + 内容迁移（2026-12-04）

## 结论

13 个官方模板与 44 张策展参考图已成为**平台级全局只读共享内容**：任何租户实例的模板中心
都能看到 13 个官方模板并正常渲染参考图；用户自建模板仍按 `tenant_id` 租户私有，M5 隔离未破。
云上已用普通账号（role=user，非管理员）完成浏览器端到端复验。

![非 admin 账号在云上实例的模板中心](platform-templates-e2e.png)

## 1. 共享层设计

沿用既有语义，不新增表、不复制数据：

| 层 | 判定 | 可见性 | 写权限 |
|---|---|---|---|
| 平台层（官方模板） | `origin='seed'` + `tenant_id=NULL` | 所有租户 + 匿名 | 只读：DELETE 403；创建接口强制 `origin='user'` |
| 租户层（用户模板） | `origin='user'` + `tenant_id=<JWT sub>` | 仅同租户 | 本租户可创建/删除；跨租户 404 |
| 团队层（P16，未上线） | `workspace_id` + 成员角色 | 空间成员 | owner/editor |

实现位置：

- 官方配方：`study-mock/server/src/templates/seed.ts`（13 个，代码内置）
- 可见性：`templates/store.ts` 的 `visibleTo()` 与 Postgres/JSONL 查询（`(origin='seed' OR tenant_id=$)`）
- 启动注入：`store.init()` 幂等 upsert；空数据卷由 `study-mock/data/templates.jsonl` 播种
- 参考图共享通道：`study-mock/server/src/templates/refs.ts`
  - `GET /api/template-refs/manifest` → 44 / 15 物料
  - `GET /api/template-refs/:material/:file` → 只读图片，路径穿越/非白名单扩展名 404
- 实例侧：`plugins/study-material-design/src/index.ts` 本地优先读
  `/opt/harness/template-refs`，缺失时带租户 JWT 回落内网 `study-backend:8896`
- 部署：`deploy/cloud/docker-compose.yml` 把仓库根 `template-refs/` 只读挂到后端
  `/opt/template-refs`；实例镜像 `COPY template-refs /opt/harness/template-refs` 作断连兜底

## 2. 内容迁移清单

| 内容 | 数量 | 云上位置 | 验证 |
|---|---|---|---|
| 官方模板 | 13 | study-backend `/data/templates.jsonl`（启动注入/刷新） | API `origin=seed` total=13；UI「官方模板 13」 |
| 参考图 | 44（15 类物料） | 后端 `/opt/template-refs`（只读挂载）+ 实例镜像 `/opt/harness/template-refs` | manifest total=44；13 张卡片 `naturalWidth>0` |
| 版权清单 | 1 | 仓库根 `SOURCES.md`（仅内部参考，不对外分发） | — |

## 3. 部署与影响

```sh
# 只重建 study-backend；不碰 caddy/spawner/实例/litellm
docker compose --env-file .env up -d --build study-backend

# 实例镜像（tag 不变，新容器生效；存量实例复制参考图即时生效）
docker build -f deploy/images/harness/Dockerfile -t "$YX_INSTANCE_IMAGE" .
```

- `yx-cloud-study-backend-1` 重建；`litellm` uptime 未中断（44 分钟），caddy/spawner/实例零重启。
- 实例镜像 sha256 `56a2720b…`；新实例直接带图。
- 存量 3 个实例（admin/测试/预热）`docker cp template-refs → /data/workspace/`，旧插件无需重启即生效。
- 断线影响：模板中心短时（后端重建数秒）；其他功能无影响。

## 4. 非 admin 实测证据

| 项 | 结果 |
|---|---|
| 账号 | 新注册普通账号，`role=user`（非 admin） |
| 实例 | `i-a42a50e705.i.anxinban.art`（新建，新镜像） |
| 模板中心 | 「全部 13 / 官方模板 13 / 我的模板 0」；13 张卡片参考图全部加载，`broken=0` |
| 内网通道 | 实例镜像内没有的 `banner/99-proxy-test.jpg`，经插件回落后端返回 **200 / 52356 bytes**；验证后已删除 |
| 后端 | `manifest → total=44`、15 个物料；`banner/01.jpg → 200 image/jpeg` |

## 5. 测试

- `node --test test/template-refs.test.mjs test/tenant-auth.test.mjs test/templates.test.mjs`：**27 pass / 0 fail**
  - 新增 refs 路由 4 条：manifest、正常图片与缓存头、路径穿越/非图片、空目录不 500
  - 租户用例强化：两个租户都看到 13 个官方模板；参考图无 JWT 401、带 JWT 200
- 全量 `npm test`：**104 pass / 8 skipped / 0 fail**
- `npx tsc --noEmit`（study-mock server）与插件 `npm run typecheck`：通过

## 6. 遗留与注意

1. 实例镜像 tag 未变（沿用 `yx-harness:0.1.0` 约定）；存量旧容器靠运行时复制参考图，
   被回收重建后自动改用新镜像内的只读副本。
2. 参考图版权仍按 `SOURCES.md`：仅内部参考，不对外分发；正式对外前需替换为自有/授权素材。
3. 模板 API 的「平台层」仍以 `origin='seed'` 表达，未新增 `scope` 字段；客户端与既有契约零改动。
