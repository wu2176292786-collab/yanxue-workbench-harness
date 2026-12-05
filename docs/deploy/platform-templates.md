# 平台级模板共享层（2026-12-04）

> 目标：模板中心的 **13 个官方模板 + 83 张策展参考图（44 张物料级 + 39 张模板专属）** 成为平台级全局只读内容，
> 所有租户实例可见；用户自建模板仍然租户私有，M5 隔离不破。

## 1. 分层语义（复用现有 origin / tenant_id / workspace 规则，不建新表）

| 层 | 数据形态 | 谁可见 | 写权限 | 现有实现 |
|---|---|---|---|---|
| **平台层** | `origin='seed'`，`tenant_id=NULL`，`user_id=NULL` | **全部租户 + 匿名** | 只读；DELETE 403 `seed_template_readonly`；创建接口强制 `origin='user'`，不接受客户端设置 | `templates/seed.ts` 代码内置 13 个配方；`store.init()` 每次启动幂等 upsert |
| **租户层** | `origin='user'`，`tenant_id=<JWT sub>` | 仅同租户 | 创建者租户可删 | M5 `visibleTo()` / Postgres `(origin='seed' OR tenant_id=$)` |
| **团队层（P16，未上线）** | `origin='user'`，`workspace_id=<id>` | 空间成员角色 | owner/editor | P15 workspace 模型预留，模板侧只做只读过滤 |

“共享语义”与 P15/P16 的团队空间一致：**可见性由所有权字段决定，不做数据复制**。
平台层故意不引入第二张表或第二套 API——`origin='seed'` 已经是既有的公共只读语义，
再加一层只会制造同步问题。

## 2. 参考图共享通道

参考图不属于任何租户（官方模板自身的 `referenceImages` 记录走 templates 表，图片文件走同一通道）。权威副本放在唯一的共享研学后端，实例镜像内再保留一份只读
副本作为断连兜底（Docker 分层，宿主机上仍只有一份，不随实例数复制）：

```
浏览器 /study/template-refs/<material>/<file>
        │（用户实例内插件）
        ├─ 本机开发：直接读仓库根 template-refs/（保持原有本地体验）
        └─ 云上实例：镜像内没有这些图 → 代理到内网研学后端
                     GET http://172.32.40.11:8896/api/template-refs/<material>/<file>
                     （带 Spawner 签发的租户 JWT）
```

后端只读挂载：`deploy/cloud/docker-compose.yml` 把仓库根 `template-refs/`
挂到 `study-backend:/opt/template-refs:ro`，路由见 `server/src/templates/refs.ts`。

- 只允许 `material/file.(jpg|jpeg|png|webp)`，做 `resolve()` 越界校验；
- `GET /api/template-refs/manifest` 返回文件清单（`total=83`）；
- 目录未同步时 manifest 为空、单图为 404，不会 500；
- 实例无外网、实例之间互访被 nftables 拒绝，但实例 → 研学后端 8896 是既有白名单，
  不需要新增网络规则；
- 实例镜像同时 `COPY template-refs /opt/harness/template-refs`，插件优先读本地，
  本地缺失才代理后端。这样后端升级图片无需重建实例；后端短暂不可达时卡片也不空。

## 3. 内容迁移清单

| 内容 | 权威位置 | 云上落点 | 分发方式 |
|---|---|---|---|
| 13 个官方模板 | `study-mock/server/src/templates/seed.ts`（代码）；`study-mock/data/templates.jsonl`（空卷种子） | study-backend 的 `/data/templates.jsonl` + 每次启动 upsert | 镜像构建时复制；启动注入；全租户共享 |
| 83 张参考图 | 仓库根 `template-refs/<material>/<n>.jpg` | ① 云服务器仓库副本 `<repo>/template-refs/`，只读挂到 `study-backend:/opt/template-refs`；② 实例镜像 `/opt/harness/template-refs` | 后端 `GET /api/template-refs/*`（内网）+ 实例镜像只读副本兜底 |
| 图片版权说明 | 仓库根 `SOURCES.md` | 不随运行时分发（仅内部参考） | — |

## 4. 部署步骤（只动 study-backend）

```sh
# 1) 同步仓库副本（必须包含 template-refs/；旧的 cloud 副本曾漏掉它）。
#    不要加 --delete：云上 deploy/cloud/.env 等运行时文件不在 git 里。
rsync -a --exclude node_modules --exclude .git --exclude .env \
  ./ root@211.159.186.39:/root/yx-workbench-cloud/

# 2) 只重建 study-backend，不碰 caddy/spawner/实例/litellm
ssh root@211.159.186.39
cd /root/yx-workbench-cloud/deploy/cloud
docker compose --env-file .env up -d --build study-backend

# 3) 验证
docker exec yx-cloud-study-backend-1 wget -qO- \
  http://127.0.0.1:8896/api/template-refs/manifest   # 期望 total=83
```

断线影响：仅 study-backend 容器重建（秒级），实例与网关不重启；模板/项目数据在
`study-data` 卷中保留。**不要**执行不带服务名的 `docker compose up`——那会触碰
并行任务正在调整的 litellm。

## 5. 验收

1. 后端（单机/测试）：`node --test test/template-refs.test.mjs test/tenant-auth.test.mjs`
2. 云上（非 admin 账号）：登录 → 进入实例 → 模板中心显示 13 个官方模板，
   卡片参考图正常渲染（非 404 占位）；「我的模板」为空。
3. 隔离：另一租户创建的用户模板，在第一个租户的「我的模板」中不可见（既有
   `tenant-auth.test.mjs` B-7/B-8 覆盖）。
