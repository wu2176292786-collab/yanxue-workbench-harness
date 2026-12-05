# 全局模型 / 插件管理台（2026-12-04）

## 目标

老板在管理台添加模型、上传插件，所有用户实例（存量 + 新开）自动获得；
普通用户没有配置模型/插件的入口。代码 commit `64e5816`，随后修复
`1f38286`、`2297b5c`、`a24edfb`、`75bc506`、`7a2a915`。

## 老板操作路径

1. 登录 `https://app.anxinban.art:9500`（admin）→ 顶栏「模型」/「插件」。
2. **模型**：填模型名（用户看到的名字）、类型（文本/生图）、上游模型名、
   渠道 baseURL、渠道密钥、单价（文本按元/百万 token，生图按元/张）→
   「添加并发布」。
3. **插件**：上传 `npm pack` 生成的 .tgz（包内 package.json 需带
   `dsh.bundle.patch`）→「上传并发布」；同名插件需先删旧版。
4. 发布 = 写 LiteLLM 动态模型 → 物化目录 → 滚动重建在线实例 → 同步存量
   虚拟密钥白名单。失败会在页面报错并提供「重新发布配置」。

## 设计

### 数据与密钥

- `platform_models` / `platform_plugins` / `platform_meta.config_revision`
  （migration `004_platform_config.sql`）。
- 渠道密钥只写 `/etc/yx/agent-config/keys/<slug>.key`（0400），数据库只有
  文件名；catalog 与浏览器都拿不到密钥。LiteLLM 侧开启
  `STORE_MODEL_IN_DB=True`，其 DB 内同样由 LiteLLM 加密。
- `/etc/yx/agent-config` 父目录 0755（catalog 要被非 root 的 gateway-front
  和 litellm 读），`keys/`、`plugins/` 0700 仅 root。

### 分发管道

```
管理台 ──> PostgreSQL ──materialize──> /etc/yx/agent-config/catalog.json
                                              │ 内网 172.32.40.2:8080
                                              │ Bearer 分发令牌
                                              ▼
                              实例 entrypoint 启动时拉取
                                ├─ 生成 yx-platform-config bundle（profile bundle 层）
                                └─ 解包插件、写 profile dependencies/bundles
```

- 「启动时拉取 + 发布时滚动重建」：存量实例在发布时停/启（数据卷保留），
  新实例开箱即用；实例无外网，走 tenant-net 内网。
- 白名单热更新：litellm 守卫（`yanxue_guard.py`）与 gateway-front 都按
  mtime 缓存读 catalog，加/删模型不需要重启这两个服务。
- 插件一期只做分发 + 启用；运行期依赖用镜像内共享
  `/opt/harness/plugins/node_modules`，复杂插件需自带依赖。

### 权限边界

- `/admin/models`、`/admin/plugins` 及所有发布/删除动作要求 `role=admin`。
- `/internal/instance-config` 与插件包只认 Bearer 分发令牌，无/错令牌 404。
- 实例 profile 关闭 plugin-manager / plugin-inventory / cordis 等入口，
  用户看不到也装不了插件；**模型清单**由平台目录决定，用户只能在清单内切换
  默认生图模型（不能增删 provider/填 key）。

### 2026-12-05 修正：平台目录改为 bundle 层

原实现用 `dsh --patch models.patch.yml` 下发模型目录。overlay 优先级高于 profile
用户层，导致主输入栏生图胶囊切换时，settings 写入被 ConfigEditor 以「更高层覆盖」
拒绝（界面报「切换失败：设置未保存，请重试」）。现改为：

- entrypoint 生成 `$DSH_HOME/platform/bundle`（`package.json` + `cordis.patch.yml`），
  软链进 profile `node_modules` 并追加到 `dsh.profile.bundles` 最后；不再传 `--patch`。
- 从 `deploy/profiles/study-lite/cordis.patch.yml` 移除重复的 `llm-pi-ai` / `image-gen`
  条目，避免用户层覆盖平台 bundle。
- profile 每次启动仍从镜像重建，但入口脚本会保留上一次的 `cordis.patch.yml` 并接在
  镜像默认层之后；平台目录 revision 变化时剔除受管条目（image-gen / llm-pi-ai），
  让管理台新增/下线的模型生效。

## 云上实测（2026-12-04）

| 项 | 证据 |
|---|---|
| 迁移 | `004_platform_config.sql` applied；catalog r1 = 6 内置模型 / 0 插件 |
| 加模型 | `yx-test-echo`（上游 MiniMax-M3.1-Flash）→ catalog r2 含该项；LiteLLM `/model/info` 可见；存量密钥 3 把同步 |
| 非 admin 实例可选 | 新账号实例 `inst_d250…`（14.1s 就绪）内 `models.patch.yml` 含 `yx-test-echo`；`dsh study-lite --patch … --dump-config` 的 llm-pi-ai 模型列表含该项 |
| 真实调用 | 实例内用用户虚拟密钥调网关 → HTTP 200，model=yx-test-echo，usage 203+8 tokens；SpendLogs `openai/MiniMax-M3.1-Flash` spend **$0.0000327 ≈ ¥0.0000045** |
| 上传插件 | `dsh-platform-hello@0.1.0` → catalog r3；实例滚动重建后插件目录/profile 依赖/bundles/软链齐全；`GET /platform/hello` → 200 `{"ok":true,"plugin":"dsh-platform-hello","version":"0.1.0"}` |
| 删除传播 | 删模型+插件 → catalog r5 = 6 内置 / 0 插件；LiteLLM 模型已删；实例重启读到 r5 |
| 权限边界 | 非 admin `/admin`、`/admin/models`、`/admin/plugins`、`/admin/instances` 403，POST 加模型 403；`/internal/instance-config` 无/错令牌 404；实例内插件管理组件 disabled |
| 预热池 | 旧镜像预热实例销毁后自动补建 `inst_d1c9…`（新镜像），启动日志显示拉取 catalog 200 |

测试账号、模型、插件均已删除；库内 `platform_*` 为 0 行，catalog revision 5。

## 本次修复的三个坑

1. **迁移容器固定 IP 冲突**（`2297b5c`）：`compose run` 与运行中的 spawner
   都占 tenant-net `172.32.40.2` → `Address already in use`。迁移前先停
   spawner，跑完再 `up -d`。
2. **catalog 目录权限**（`75bc506`）：父目录 0750 root:root，gateway-front
   （uid 1000）与 litellm（uid 65532）读不到，表现为「加了模型但调用仍 403
   model_not_allowed」。父目录 0755。
3. **虚拟密钥轮换顺序**（`a24edfb`）：LiteLLM 要求 key_alias 全局唯一，
   旧钥还在时 `/key/generate` 400（`Key with alias … already exists`），
   导致 spawner 重启后的首次实例启动与发布滚动刷新失败。改为先删旧钥再签
   新钥；删除失败则本次启动失败并重试。

另：nftables 补「实例 → Spawner 8080」双向放行（`7a2a915`），否则实例拉
catalog 超时并静默回退内置模型。

## 遗留

1. 修复前首次发布失败，owner 的旧实例停在 `stopped`；下次登录自动按新镜像
   启动，数据卷未动。
2. 发布是同步动作，实例多时管理台请求会变长；失败重试入口是「重新发布配置」。
3. 插件运行期依赖只共享镜像内已有的 `@deepseek-ai/dsh-tools`/`dsh-llm`。
4. 分发令牌只支持手动轮换（改 `.env` → 重建 spawner → 重启全部实例）。
5. 预热池不会随发布自动换镜像，改镜像后需销毁一次预热实例。
6. 宿主机有 2 个历史预热卷残留（早期销毁实例），不影响运行。
