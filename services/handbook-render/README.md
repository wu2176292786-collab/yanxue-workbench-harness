# handbook-render — 手册隔离渲染签名服务

> 计划：`docs/plans/2026-12-18-handbook-verification-service.md`（契约 §5）。
> 2026-12-18 新增。

## 它是什么

手册核验链里**唯一的持钥者**。手册「登记」要求文件走密码学来源核验链：

```
渲染服务（本服务）：拉后端已核对章节 → 确定性渲染 DOCX/PDF → 用 (租户,实例)
                   专属 Ed25519 私钥签名 → 上传后端 → 回读字节比对
研学后端：          用按租户+实例钉住的公钥注册表验签 + 核对 sha256/魔数/版本
```

私钥只存在本容器卷 `handbook-keys`（0700）；实例容器里的 Agent 够不着。
所以 Agent 即使偷到令牌直接调本服务，最坏结果也只是渲染出合法手册——没有
伪造能力（计划 D1）。

## HTTP API（契约 §5.1）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/render` | `Authorization: Bearer <租户JWT>`；请求体 `{projectId, audience, expectedRevision, handbookVersion, format}`；200 返回 `{ok,fileName,edition,digest,title,inputRevision,handbookVersion,format,bytes}` |
| GET | `/healthz` | `{ok, libreoffice, python}`（平台探针） |
| POST | `/admin/revoke` | `x-yx-admin: <YX_HANDBOOK_ADMIN_TOKEN>`，体 `{tenantId, instanceId}` → `{ok, revoked}`（spawner 实例销毁钩子调用） |

失败语义：409 版本过期 / 403 不可信或无权限 / 404 找不到项目 / 422 参数错误 /
500 渲染或签名失败 / 503 排队超时。任何一步失败整体报错，不产生半成品登记。

## 环境变量（契约 §5.2）

| 变量 | 说明 |
|---|---|
| `YX_TENANT_TOKEN_SECRET` | JWT 验签共享密钥（与 spawner/后端同一把） |
| `YX_TENANT_TOKEN_ISSUER` / `YX_TENANT_TOKEN_AUDIENCE` | 默认 `yanxue-spawner` / `yanxue-study-backend` |
| `YX_STUDY_API_BASE` | 研学后端内网地址（默认 `http://study-backend:8896`） |
| `YX_HANDBOOK_KEYS_DIR` | 私钥卷目录（默认 `/data/keys`，0700） |
| `YX_HANDBOOK_REGISTRY_FILE` | 公钥注册表 JSON 写出路径（默认 `/data/registry/handbook-public-keys.json`） |
| `YX_HANDBOOK_ADMIN_TOKEN` | `/admin/revoke` 共享头令牌 |
| `YX_HANDBOOK_RENDER_CONCURRENCY` | 渲染并发上限（默认 2，LibreOffice 内存吃紧） |
| `DSH_OFFICE_PYTHON` | 镜像内 venv 解释器（`/opt/handbook/.tools/office-venv/bin/python`） |
| `YX_HANDBOOK_SOFFICE_BIN` | LibreOffice 可执行文件（默认 `soffice`） |
| `YX_HANDBOOK_RENDER_PORT` | 监听端口（默认 8081） |

## 模块

- `src/jwt.ts` — 租户 JWT 验签（HS256，与后端 `tenant/auth.ts` 同语义）
- `src/registry.ts` — 密钥对生成/持久化 + 注册表原子写（tmp → fsync → rename）+ 吊销
- `src/render.ts` — 拉 `/render` 视图 + `buildSimpleOfficeSpec` + python-docx + soffice + 字体核验
- `src/upload.ts` — 签名（`yx-book-v1:sha256(auth):fileName`）+ POST + 回读比对
- `src/queue.ts` — 并发闸（计数信号量 + 排队超时）
- `src/app.ts` — HTTP 路由
- `src/office/*` — 移植自 `plugins/study-manual/src/` 的渲染 spec 逻辑（允许复制后改造）
- `vendor/python/*` — 移植自 `plugins/study-manual/vendor/python/` 的 python-docx 运行时

## 测试

```bash
DSH_OFFICE_PYTHON=/abs/path/to/office-venv/bin/python node --test --test-concurrency=1 test/*.test.mjs
```

- `jwt.test.mjs` / `registry.test.mjs` / `queue.test.mjs` — 单元测试
- `roundtrip.test.mjs` — **最关键**：与后端真实 `handbook-files.ts` 的签名/验签
  roundtrip（真实 Fastify 后端 + 真实 python-docx 渲染 + 真实 Ed25519 签名）

## 部署

见 `deploy/images/handbook-render/Dockerfile` 与 `deploy/cloud/docker-compose.yml`
的 `handbook-render` 服务段。卷：`handbook-keys`（rw，仅本服务）、
`handbook-registry`（本服务 rw、后端 ro 同路径）。
