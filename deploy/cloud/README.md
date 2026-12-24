# Wave2 云上部署手册（内测，10 实例目标）

## 升级前核对

- 部署脚本强制镜像可溯源（2026-12-21 工作包 1-1）：工作树脏或 HEAD 未推送时拒绝执行；同一批次所有一方镜像共用 `yx-*:<短SHA>-amd64` 标签，每个镜像写入 `org.opencontainers.image.revision` 完整提交号（`docker inspect` 可读）。`.env` 里的 `YX_INSTANCE_IMAGE` 已被忽略——实例镜像标签只由提交号决定。每次均按缓存重建，Spawner 从该镜像复制内置插件清单，启动前逐文件核对摘要。已运行实例需按正常流程重建才会切换版本。
- **构建种子**：`study-backend`/`study-press` 镜像依赖不入 git 的种子（字体、OCR 语言数据、Python wheelhouse、模板种子 templates.jsonl）。部署脚本在构建前用 `deploy/cloud/seeds/manifest.txt` 做内容校验（普通文件按字节 sha256；`.gz` 锚定解压后内容的 sha256——gzip 容器字节跨 zlib 实现不同，允许不同）；缺失或不符时拒绝部署。首次部署或种子损坏时取回：`bash deploy/cloud/seeds/provision.sh <仓库根>`（按 `sources.txt` 下载并自动复检；缺失/损坏的条目会重新取回，清单外多余文件需人工删除）。种子内容变更必须更新清单并走 PR。provision 不会触碰受版本控制的文件（tsx 在临时目录安装，与 npm/Node 版本无关）——provision 后工作树必须保持干净，`deploy/cloud/seeds/selftest.sh` 对此有断言。
- **不要绕过 deploy.sh 手工 compose build**：不导出 `YX_TAG`/`YX_REVISION` 的构建会产出 `yx-*:untagged`、revision label 为空的镜像——不可溯源且不被 teardown 管理。唯一支持的构建路径是 `deploy.sh`。
- 团单通过平台单独安装。插件目录执行 `npm run release`，使用仓库根目录 `dist/trip/` 下通过解包测试的 tgz。行业知识变化时要同步更新实例镜像和团单包，并保留上版包供回滚。
- 核对积分预留令牌 `YX_BUDGET_TOKEN`，空值会关闭预留。用 `YX_BUDGET_RESERVE_TEXT`（默认 5）和 `YX_BUDGET_RESERVE_IMAGE`（默认 12）替代无效的 `YX_BUDGET_RESERVE_CREDITS`。移除旧金额预算变量 `YX_DAILY_BUDGET_CNY` 及外部重置任务，核查旧密钥是否仍需限额。不要批量清零历史支出。
- `YX_IMAGE_QUOTA_ENABLED=0` 关闭每日张数上限。网关与 Spawner 必须指向同一 Redis 和同一图片事件流。上线后核对成功张数、流水与余额，过去缺失的事件不会自动补记。


> 目标机：`root@211.159.186.39`（腾讯云 Rocky Linux 9.4，4 核 15GB）
> 本目录是全部云上操作的唯一入口。三套手册：**部署 / 回滚 / 清理**。
> 红线：不碰宿主机既有生产（14 个容器、22/80/443 端口、nginx、mysql 等）；
> 所有资源 `yx-` 前缀。**2026-12-04 起上游为真实 provider**（MiniMax 文本 +
> tokenfree 生图，会产生真实费用，密钥在 `/etc/yx/` 0400 文件）；
> 切回零费用 mock：`./deploy.sh --mock`（详见 deploy.sh §1.2 与 PRICING.md）。

## 架构一览（2025-12-04 HTTPS 终态）

```
浏览器（内测用户）
  │  https://app.anxinban.art:9500            （注册/登录/管理台）
  │  https://i-<随机>.i.anxinban.art:9500     （实例反代，D2 随机子域）
  ▼  TLS（Let's Encrypt 真证书，DNS-01 签发）
yx-cloud-caddy-1 :9500（唯一对外端口）──► yx-cloud-spawner-1 :8080
                                           │ DOCKER_HOST=tcp://docker-api-proxy:2375
                                           ▼  （docker-net internal，仅代理+spawner 两成员）
                                yx-cloud-docker-api-proxy-1（持真实 docker.sock，正向白名单）
                                           │
                                yx-tenant-net（internal，无外网路由）
                                  172.32.40.2   spawner
                                  172.32.40.10  gateway-front
                                  172.32.40.11  study-backend（研学 mock，JSONL）
                                  172.32.40.x   实例容器（runsc + 自定义 seccomp + 全套加固）
                                           │
yx-egress-net（普通 bridge）:  litellm（管理面 127.0.0.1:9511）──► mock-upstream（唯一上游）
                                litellm-pg / redis / spawner-pg（spawner-pg 在 yx-spawner-net internal）
```

- 实例出公网：不可达（internal 网络）+ nftables 二层白名单双保险。
- 实例互访：nftables `bridge yx_tenant` 拒绝；只允许 实例↔网关/研学后端、Spawner→实例 3180。
- runsc 下 Docker 内嵌 DNS 不可用（R3 §5.8-6），实例用**静态 IP** 访问网关与研学后端。

## ⚠️ EdgeOne 拦截实测（2025-12-04，决定了 HTTPS 形态）

国内网络环境的硬约束，逐项实测（`curl --noproxy` 排除本地代理）：

| 访问形态 | 结果 |
|---|---|
| 域名 + HTTP GET（**任何**非标准端口，9500/9501/9520/9599 全测） | **302 → dnspod.qcloud.com/webblock，全灭** |
| 域名 + HTTP GET + `/etc/hosts` 绕过 DNS | 同样被拦（拦截看传输中 Host 头，不看 DNS 解析） |
| 域名 + HTTP POST 带 body | 穿透（401 到达真实服务器）——但浏览器形态不可用 |
| 裸 IP + HTTP | 正常（200） |
| 域名 + **HTTPS**（哪怕自签证书，含任意子域 SNI） | **正常（200），完全不被拦** |
| nip.io 泛解析域名 | 与用户自有域名一视同仁，同样被拦 |

结论：**备案完成前，「域名 + HTTP」这条路在大陆腾讯云上不存在**（与端口
无关）。HTTPS 后 HTTP 层不可见，拦截不触发。SNI 明文可见但目前未触发拦
截——这是内测期的观察事实，不是承诺；若日后 SNI 也被纳入，唯一出路是
ICP 备案。

## 一、部署

### 前置（已就绪，重装机器才需要）

1. gVisor runsc 已安装并注册到 Docker（wave1 留下的，未重启过 Docker）。
2. 仓库副本在 `/root/yx-workbench-cloud/`（rsync 自本机 harness-poc）。
3. DNSPod API Token 在 `/etc/yx/dnspod_token.env`（0400 root only，
   格式 `DP_Id='...'` / `DP_Key='...'`）——只用于证书签发，不签证书可以没有。

### DNS 配置指引（域名服务商侧，用户操作）

需要在 DNSPod（anxinban.art 的权威 DNS 已确认在 DNSPod：
`belle/catta.dnspod.net`）加 **2 条 A 记录**：

| 主机记录 | 记录类型 | 记录值 | 说明 |
|---|---|---|---|
| `app` | A | `211.159.186.39` | 入口站（注册/登录/管理台） |
| `*.i` | A | `211.159.186.39` | 实例泛解析（每个用户实例一个随机子域） |

TTL 默认 600 即可。apex（`@`）A 记录可选，不影响系统运行。

**DNSPod 控制台路径**：console.dnspod.cn → 我的域名 → anxinban.art →
添加记录 → 主机记录填 `app`（再重复一次填 `*.i`）→ 类型 A → 值填 IP → 保存。

**阿里云万网控制台路径**（若域名在万网）：控制台 → 域名 → 解析 →
添加记录 → 主机记录 `app` / `*.i` → 类型 A → 记录值 IP。注意：若域名
NS 在 DNSPod 而你在万网加记录，**不会生效**——记录必须加在权威 DNS
服务商一侧。查权威：`dig NS anxinban.art +short`。

验证生效（约 1-10 分钟）：
```sh
dig +short app.anxinban.art @8.8.8.8        # 应返回 211.159.186.39
dig +short anything123.i.anxinban.art @8.8.8.8   # 泛解析任意子域都应返回同 IP
```

⚠️ 公网验证通过后再继续：腾讯云 EdgeOne 对「域名+HTTP GET」的拦截
（见上表）意味着浏览器必须走 `https://`，**http:// 形态的入口链接不要
发给用户**。

### 浏览器操作证明与 A5 试点

部署机需有 Python 3.8 或更新版本。`deploy.sh` 在写入 `/etc/yx/`、生成其他令牌、构建镜像之前先运行 `prepare-proof-env.py`。也可以在 `deploy/cloud` 目录单独运行下方命令，只准备 `.env`，不启动服务。

```sh
python3 -I -B prepare-proof-env.py .env
```

- `YX_BROWSER_PROOF_KEY` 只由 Spawner 和研学后端共享。两端从同一份部署配置取同一个值，禁止传给租户实例和预热池。配置缺失或两端不一致时，工作台的用户写入会失败。
- 现有 `.env` 须为部署用户持有的普通文件。脚本只填充缺失或留空的密钥，每项独立生成 32 个随机字节，编码为 64 位小写十六进制。保留已有非空值，文件权限收紧至 `0600`。手工配置须为单行、64–128 位小写十六进制字面量。重复定义、格式错误、三项密钥互相复用或外部环境变量覆盖时，脚本在写入前停止。不要导出这些变量或输出 `.env`、完整 Compose 渲染结果和容器环境。
- 生产已使用多份 `--env-file` 或覆盖编排时，应先核对实际发布链，在原有密钥所在文件上运行辅助脚本。保留原来的配置顺序、覆盖文件和固定镜像。不要用基础编排重建现有试点环境。更换证明密钥时成对更新并重建对应服务，单独 `restart` 不会重新加载环境变量。通过浏览器确认一次测试项目的策划阶段，核对保存结果，并确认实例中的 Agent 不能执行同一用户操作。

只有明确准备 A5 试点时，才运行下方命令。该命令同时补齐通用证明、独立的 A5 证明与调度密钥，不加载试点编排，也不改动付费开关。

```sh
python3 -I -B prepare-proof-env.py .env --a5-pilot
```

`YX_A5_BROWSER_PROOF_KEY` 配给 Spawner 和研学后端，`YX_A5_DISPATCH_SECRET` 配给研学后端和网关前置。两个值彼此独立，也不得与通用证明相同。试点还需单独核对用户、租户、实例、固定镜像和专用目录。默认部署 `YX_STUDENT_A5_PAID_PILOT_ON` 保持默认的 `0`。本地回归使用 `bash test-prepare-proof-env.sh`，仅操作临时目录。

### 研学后端 PostgreSQL 切换（2026-12-22 工作包 2-1，默认关闭）

研学后端的数据面有两种存储形态：`DATABASE_URL` 未设置时走 JSONL 文件 + 内存 auth（当前生产形态）；设置后走 PostgreSQL + PG auth（boot 自动跑迁移）。compose 里 `DATABASE_URL` 用 `${YX_STUDY_PG_ON:+…}` 惰性展开接线，**默认关闭、生产行为零变化**。study-pg 是研学后端自己的库（业务七域 + auth），与 spawner-pg（实例编排）、litellm-pg（密钥账本）互不共享，只在 `internal` 的 study-net 入网、不发布宿主端口、独立卷 `study-pgdata`。

**开关三态语义（重要，compose 插值只有有值/无值两种状态）**：

- **关闭的唯一方式**：`YX_STUDY_PG_ON` 行不存在或为空串。此时 `DATABASE_URL`/`POSTGRES_PASSWORD` 渲染为空串，study-pg 服务因 profile 不在场不存在，后端照常走 JSONL。
- **任何非空值都算「开」**：`YX_STUDY_PG_ON=0`、`=false`、`=空格` 全部是「开」。要关必须清空整行，不是改值。
- **半激活态没有兜底**：开关在场而密码缺失 → `docker compose config` 阶段直接失败；开关在场而 study-pg 不在场（profile 未激活/容器停止）→ 后端如实连不上库启动失败，**绝不回落 JSONL**——回落会造成双写分裂，这是切换的生死线，不是故障。

**激活三件套缺一不可**（`.env`）：

```sh
YX_STUDY_PG_ON=1
COMPOSE_PROFILES=study-pg            # 与 a5-pilot 共存时逗号并列：a5-pilot,study-pg
YX_STUDY_PG_PASSWORD=$(openssl rand -hex 32)   # URL 安全随机值，字符集限 [A-Za-z0-9._~-]——它内联进 postgresql:// 连接串
```

**启动顺序**：study-pg 与 study-backend 之间**故意没有 depends_on 硬依赖**（若有，关闭态下不存在的 study-pg 会拖死 study-backend）。开启时先起库待 healthy 再起后端：

```sh
docker compose … up -d study-pg        # 待 healthy（healthcheck pg_isready，最多约 150s）
docker compose … up -d study-backend   # 偶发竞态只表现为后端重启后自愈，不会写坏数据
```

**切换的正确姿势（先验证，后切换）**：

1. **预发排练**：staging 的 `staging-env-write.py` 旋钮 `YX_STUDY_PG_ON` 非空时会自动把 `study-pg` 编进 COMPOSE_PROFILES（密码独立 pin，不复制生产值）——半激活态不能靠运维记忆回避。
2. **数据导入**：JSONL 快照导入用 `study-mock/server/scripts/import-jsonl-to-pg.mjs`（迁移先行、单事务整体回滚、`ON CONFLICT DO NOTHING` + SQL 内整行比较——**同快照重跑幂等，同键异值报错整批回滚**，从不 UPDATE/DELETE 既有业务行）。导入器只做初次装载，不做跨快照增量同步。
3. **对拍验证**：切换前用 `study-mock/server/scripts/pgparity/` 双端对拍工具验证「同一份数据两种模式对外行为一致」（156 条路由清单全条目对账 + 探针对拍 + 阴性对照），用法见该目录 README。对拍库会被 DROP SCHEMA——只能用一次性测试库。
4. **健康证据**：`/api/health` 的 `drivers.authStore` 如实报告 `memory`（JSONL 态）或 `postgres`（PG 态）——切换后第一件事是看它。

**回滚语义（如实，不可逆性要想清楚）**：PG 态的写入**不会**回写 JSONL。开关一旦开过、后端在 PG 态接受过任何写入，再把 `YX_STUDY_PG_ON` 清空回滚，JSONL 目录里只有切换前的旧数据——PG 期间的写入全部丢失（PG 卷仍在，可再切回）。因此：切换后想保留回滚能力，窗口期内业务写入即构成沉没；安全的回滚只在「开启后验证未通过、尚无真实写入」时成立。备份照常：study-pgdata 卷纳入卷备份清单（`docker compose` 卷），导入前的 JSONL 快照本身是最好的回滚保险。

### 学生 A5 试点（2026-12-21 并入 base；第三轮评审返修后双层硬门控）

原 `docker-compose.student-a5-pilot.yml` overlay 已并入 base 文件（文件已删除），
门控是**两层**的，缺一不可，而且两层都在 config 期硬校验：

1. **总开关 `YX_A5_PILOT_ON`**（`.env` 里设为精确的 `1`）：三个常驻服务
   （spawner / gateway-front / study-backend）的全部试点接线——密钥、试点标识、
   常数——都用 compose 惰性展开 `${YX_A5_PILOT_ON:+...}` 注入。**开关为空时，
   无论 .env 里写了多少 A5 变量，容器拿到的一律是空串**：paid/pilot 运行时
   配置缺失，付费路由根本不注册（不是「注册了但不可用」），gateway 也不会
   因为半配置启动即崩。⚠️ **只接受精确的 `1`**：compose 的 `:+` 语义下任何
   非空值（含 `0`！）都是「开」，`write-release-manifest.sh` 会拒绝其他取值
   ——要关闭就把整行清空或注释。
2. **`.env` 里的 `COMPOSE_PROFILES=a5-pilot`**（**不是** CLI `--profile` 标志）：
   `a5-volume-init` / `a5-renderer` 两个服务只在 profile 激活时存在。
   第三轮评审返修后这层成为 config 期硬门：compose 插值层唯一能观测 profile
   激活的凭据是 `COMPOSE_PROFILES` 这个变量，而 CLI `--profile` 标志对它不可见
   （实测）——所以激活契约只允许 .env 写法。总开关为 1 而该变量为空时，
   哨兵 `x-a5-profile-gate` 在 config 期直接失败并点名 `COMPOSE_PROFILES`；
   反过来 profile 激活但开关为空时，a5 镜像展开为空串，config 报
   `invalid compose project`。两个方向的半激活都活不过 config 期，付费路由
   连注册的机会都没有。

激活试点的步骤（全部完成前不要开 `YX_STUDENT_A5_PAID_PILOT_ON=1`）：

1. `python3 -I -B prepare-proof-env.py .env --a5-pilot` 补齐三把密钥；
2. `.env` 配齐：`YX_A5_PILOT_ON=1`、`COMPOSE_PROFILES=a5-pilot`、
   `YX_A5_PILOT_TENANT_ID` / `YX_A5_PILOT_INSTANCE_ID` /
   `YX_A5_PILOT_USER_ID` / `YX_A5_INSTANCE_IMAGE_ID`（钉给试点用户的实例镜像 immutable sha256）/
   `YX_A5_HOST_VIRTUAL_KEY_DIR`（宿主侧专用 0700 **已存在的绝对路径**目录）/
   `YX_A5_RENDERER_IMAGE`（经过验证的渲染镜像）；
3. **跑派生与校验**：`bash write-release-manifest.sh`。它做三件 compose
   插值做不到的事：校验密钥目录存在/绝对路径/是目录并按开关状态把 bind 源
   写进清单（关闭=`./a5-vkey-placeholder` 占位空目录，激活=真实目录——
   直读 `YX_A5_HOST_VIRTUAL_KEY_DIR` 会让关闭态也挂真实目录，评审 P1-1）；
   校验开关/Profile 一致性；校验镜像钉在场（见下节）。deploy.sh 每次部署
   也会自动跑它，不必手工重复；
4. 用 config 验证接线，再全量启动（`COMPOSE_PROFILES` 已在 .env，
   命令行**不要**再加 `--profile`——加了只会更早撞哨兵错误）：

   ```sh
   docker compose -f docker-compose.yml --env-file .env --env-file release-manifest.env \
     config --no-env-resolution >/dev/null && echo 接线渲染通过
   docker compose -f docker-compose.yml --env-file .env --env-file release-manifest.env up -d
   # a5-renderer 对 a5-volume-init 有 depends_on(service_completed_successfully)，
   # 属主修正先于渲染工人启动，不需要手工先跑 init。
   ```

**停用试点**：`.env` 里清空 `YX_A5_PILOT_ON`（整行置空）并从
`COMPOSE_PROFILES` 移除 `a5-pilot`，跑一次 `bash write-release-manifest.sh`
（bind 源落回占位目录），再 `up -d`。付费/试点密钥、回执卷数据保留在卷里，
不随停用删除。

**密钥目录 bind 的穿透面（评审 P1-1 修复记录）**：关闭态下 study-backend 的
`/run/student-a5-keys` 挂载的是仓库内空目录 `./a5-vkey-placeholder`；激活态
才挂真实目录。这个切换由清单派生变量 `YX_A5_KEYDIR_BIND_SOURCE` 承载，
因为 compose 插值没有「测试变量 A 的开关状态再回退常量 B」的 if/else 形态
（`:-` 只判变量自身空否）。手改清单里的该行不是受支持的操作——重跑
`write-release-manifest.sh` 会按 .env 重算。

嵌套回退语义：spawner 的金丝雀用户/镜像在 `YX_INSTANCE_CANARY_*` 未显式配置时
回退到试点变量（门内）；证明/用户输入以 `YX_A5_*` 正名优先、旧键名
`YX_STUDENT_A5_*` 兜底（兼容存量 env-file）。显式 `YX_INSTANCE_CANARY_*` 不受
试点开关限制（通用机制，非试点运营也可显式钉）。

镜像钉（评审恢复的原 overlay 安全机制，第三轮返修补齐部署侧语义）：
`YX_A5_STUDY_BACKEND_IMAGE` / `YX_A5_GATEWAY_IMAGE` / `YX_A5_SPAWNER_IMAGE` 三个
**可选**钉，设了就必须被采用（优先于发布清单批次镜像）。部署侧两条硬保证
（评审 P1-2）：

- **带钉服务不参与批次构建**：compose build 会把 `image:` 解析结果当构建产物
  标签，直接 build 会用当前源码覆盖钉标签（digest 钉则 `build tag cannot
  contain a digest` 直接失败）。deploy.sh 的构建清单由
  `write-release-manifest.sh --print-build-list` 计算，带钉服务自动剔除；
- **钉必须已在 docker 本地**：`write-release-manifest.sh`（deploy.sh 每次
  部署都跑）对每枚钉做 `docker image inspect`，缺席即拒绝部署——否则
  compose up 会现场构建一个同名镜像顶上，钉名存实亡。钉的形态不限
  （普通标签 / `repo@sha256:digest` / 裸 sha256 id），inspect 通即算在场。
  用钉前请先自行拉取/载入经验证的镜像。

与原 overlay 的差别：原 overlay 把它们做成必填——单文件链里发布清单本身就是
「本批次已验证镜像集」，钉降级为可选覆盖；退役时从 `.env` 删除这三行即回退
到批次镜像（下一批 deploy.sh 起恢复构建）。`YX_A5_RENDERER_IMAGE` 仍是开关为 1
时的必填项（渲染镜像没有批次对应物）。

⚠️ 历史迁移注意：生产旧链（2026-12-21 之前）叠加过多份 overlay，env 继承自
`student-a5.env` 等文件。切到单文件链后这些 env-file 不再需要出现在 compose 命令行
——其中只有 A5/金丝雀变量仍有意义，应并入 `.env`；其他 overlay 注入的项已全部在 base。

### 发布清单（2026-12-21，工作包 1-3）

compose 的镜像字段全部从 `release-manifest.env` 插值（`${YX_*_IMAGE:?}`）。
**文件链只有一个 compose 文件，env 链是两份**：`.env`（站点配置与密钥引用）+
`release-manifest.env`（本次发布的镜像标签）：

```sh
docker compose -f docker-compose.yml --env-file .env --env-file release-manifest.env ...
```

- `deploy.sh` 每次部署重写清单：一方镜像的标签统一是本次提交的批次标签
  `yx-*:${YX_TAG}`（1-1 机制，`build-provenance.sh` 门禁保证干净且已推送，
  每个镜像另带 `org.opencontainers.image.revision` 完整提交号）；litellm 写的是
  deploy.sh 的决断结果（ghcr 官方优先，`yx-litellm:cloud` 兜底）。study-press /
  photo-deck / browser 自 1-1 起同样由 compose 批次构建，没有「外部发布链保留旧值」。
  缺清单时 compose 连 `config` 都渲染失败——这是有意设计：单文件链的镜像身份
  只有一个来源，不存在「忘了挂哪份 overlay」。
- **不进 git**。理由：它记录的是「这台服务器这次部署用了哪些镜像」，是被部署
  提交的产物；进 git 则每次发布都要在部署提交之后再补一条只含镜像标签的噪音提交
  （而该提交自身不可能是被部署的提交，审计链反而是断的）。「哪个提交部署了什么」
  的审计留痕由发布日志（1-2 的 `docs/ops/release-log.md`）承担，那是一处一份追加
  记录，不污染主干历史。
- 回滚不靠编辑清单：镜像标签就是提交号，按下面「按提交号回滚」checkout 旧提交
  重跑 `deploy.sh`，清单随该提交自然重新生成。手工编辑清单不是受支持的路径
  （会与 compose 批次构建产出的真实标签脱节）。
- A5 试点渲染镜像不进清单，激活时配在 `.env`（清单不含该键，`.env` 的值自然生效）；
  `YX_A5_STUDY_BACKEND_IMAGE` / `YX_A5_GATEWAY_IMAGE` / `YX_A5_SPAWNER_IMAGE` 三个
  可选钉同理（在 `.env`，优先于清单批次镜像，见上节）。

### compose 链校验与手册渲染服务（2026-12-21）

- base `docker-compose.yml` 的变量分两类：必填（`${VAR}` / `${VAR:?...}`）和可选（`${VAR:-...}`）。`.env.example` 覆盖全部必填变量；其中几把令牌由 deploy.sh 自动生成，镜像变量由发布清单注入，在 .env.example 里以注释行说明。
- 每次改动后跑 `node scripts/check-compose.mjs`（仓库根目录；CI 的 `compose` 任务跑同一个脚本）：变量覆盖、生产同款变量集渲染（**不含** handbook 变量）、默认链结构断言（无 handbook/a5 服务、A5 注入全空、image 全非空）、手册 overlay 渲染、A5 试点 profile 渲染、内网 subnet 冲突等校验。`docker compose config` 用 `--no-env-resolution`，不解析 `/etc/yx/*.env` 密钥文件，所以本机没有这些文件也能验证。
- **手册隔离渲染签名服务不在默认链**：它在 `docker-compose.handbook.yml`（有意保留的唯一可选 overlay）。启用时在 compose 链末尾追加它并在 `.env` 配好 `YX_HANDBOOK_ADMIN_TOKEN`：

  ```sh
  docker compose -f docker-compose.yml -f docker-compose.handbook.yml \
    --env-file .env --env-file release-manifest.env up -d spawner handbook-render
  ```

  ⚠️ **必须同时重建 spawner**：overlay 把 `YX_HANDBOOK_RENDER_BASE` /
  `YX_HANDBOOK_ADMIN_TOKEN` 注入 spawner 环境，只 `up handbook-render` 不会
  更新已在运行的 spawner——地址不下发，实例插件仍显示「尚未开通手册文件核验」。
  默认链（不挂 overlay）spawner 两项配置为空，spawner 按「未开通」处理，
  **不会把手册服务地址下发给实例**；这是有意设计：禁用靠配置缺失，
  不靠「地址无人应答」（避免租户凭据误投到无人审计的地址）。

### 发布流程（2026-12-21 工作包 1-2）

**发布（任何一次上生产的部署）走 `release.sh`，不要直接跑 `deploy.sh`。**
**适用范围**：`release.sh` 是「已部署环境的再发布」——它的备份前置要求
备份对象（数据卷、数据库、`/etc/yx`）已经存在，冷环境必然拒绝（这是
「没有备份底牌不部署」的正确方向，不是缺陷）。**全新机器 / 灾难恢复的
首次部署走 `deploy.sh`**（见下文「首次部署步骤」：它会自动生成四个分发/
浏览器令牌并追加到 `.env`、生成自签证书），首次跑通之后的一切发布都走
`release.sh`。
`deploy.sh` 管「怎么构建部署」，`release.sh` 在它之上管「什么时候、谁能发、
发前留什么底、发完怎么记」：

```sh
ssh <生产机>
cd /root/yx-workbench-cloud/deploy/cloud
YX_OPERATOR=<你的名字> bash release.sh                # 正常发布（冒烟 --quick，零费用）
YX_OPERATOR=<你的名字> bash release.sh --full-smoke   # 冒烟升级为完整链路（注册→实例→隔离矩阵）
YX_OPERATOR=<你的名字> bash release.sh --llm-chain    # 冒烟追加真实上游探针（真实计费！见下）
YX_OPERATOR=<你的名字> bash release.sh --mock         # 切回零费用 mock 上游（其余照常）
```

**操作人是硬门槛**：生产是共享 root 登录，操作人解析为 root/unknown 时
发布被拒绝（退出码 2）——「操作人 root」的日志等于没有审计。取值
`YX_OPERATOR` > `SUDO_USER` > 系统登录用户，请每次显式带上。

顺序与门禁：

1. **部署锁**（`deploy/cloud/.release-lock`）：内核 flock——经 python3 fcntl
   抢锁后 exec 重入自身，持有期=进程生命期。同一时刻只允许一个发布；
   后来的被明确拒绝（退出码 3，stderr 打印持有者 pid/操作人/开始时间 +
   fd 排查指引——锁的实际持有者可能是上个发布遗留的孤儿部署子进程，
   用 `lsof`/`fuser` 查真正持有 fd 的进程）。进程死亡（含 kill -9）锁由
   内核自动释放，没有「忘放锁」和死锁；发布中被 kill 时，仍在运行的
   部署子进程继承锁继续持有——后来者要等它退出，这是设计语义不是缺陷。
2. **前置检查**（失败零副作用，不部署不备份）：.env/deploy.sh/backup.sh/
   smoke.sh 就位、运行环境（Linux+root+docker+runsc，与 deploy.sh 硬失败面
   对齐）、构建种子 sha256 校验、build-provenance（干净+已推送）、
   A5 派生校验（write-release-manifest.sh --validate-only 纯校验：开关真值/
   COMPOSE_PROFILES 一致性/密钥目录/镜像钉存在性）、手工必填键静态扫描、
   compose config 用本批次标签渲染通过、备份盘空间底线（默认 2GiB）。
   **手工必填键扫描**（2026-12-22 排练修复）：compose 的 `:?` 必填变量分
   三类——deploy.sh 自动生成令牌（`YX_PLATFORM_CONFIG_TOKEN`/`YX_BROWSER_TOKEN`/
   `YX_BROWSER_PROXY_TOKEN`/`YX_BROWSER_PROOF_KEY`）缺失时用临时占位 env
   补位渲染（不写 `.env`，前置零副作用语义不变；真实值由 deploy.sh 部署时
   生成追加）；发布清单镜像变量由本批次临时清单供给；其余（PG 密码/
   master key/会话与租户密钥/`YX_DECK_INTERNAL_SECRET`）是手工运维配置，
   缺失时前置逐条点名并提示对照 `.env.example` 填写，不再让运维从一串
   compose 插值报错里自己猜。
3. **发布前备份**：ops/backup.sh（1-6，暖备份：两个 PG 库 + 全部数据卷 +
   /etc/yx）。产物在 `/root/yx-backups/release/`（与每日备份分开，不挤占
   保留名额；输出根经 CLI `--output-root` 传入，/etc/yx-backup.conf 无法
   改道）。备份失败（exit 1/2）发布中止——**没有备份底牌不部署**；
   exit 3（无异地副本）/4（partial_warnings，活跃卷读取中变更是常态）如实
   警告放行并记入发布日志。rc 自述成功不算数：新产物目录必须真实存在且
   含 manifest.json+SHA256SUMS，否则按备份失败中止。保留最近 8 份
   （`YX_RELEASE_BACKUP_PRUNE_KEEP` 可改）——备份在根分区，无限累积有
   写满磁盘的平台中断事故先例。发布备份不替代每日定时备份：定时备份是
   「平时」的灾难恢复点，发布前备份是「变更前一刻」的回滚点，时间点
   语义不同互为补充。一致性口径：不停写（实例在发布期间继续运行，暖
   备份最多丢发布窗口内的少量写入，与定时备份恢复粒度相同）——
   ops/README 里「停写窗口」是 1-2 的决策事项，此处决策就是不停写，
   理由如上。
4. `bash deploy.sh`（构建/起栈/迁移/nftables，含它自己的全部门禁）。
5. **冒烟**：默认 `smoke.sh --quick`（栈健康 + 网关零费用接线验证 +
   研学后端）。spawner 就绪探针是有界等待（默认 90s，间隔 2s，
   `YX_SMOKE_SPAWNER_READY_TIMEOUT`/`_INTERVAL` 可覆盖）——重建 spawner 的
   发布后冒烟会撞上启动窗口，等待只针对「启动就绪」这一件事，就绪后的功能
   用例仍严格一次判定，超时仍然 FAIL 并给出最后一次失败原因（2026-12-22
   排练实证过「发布成功却被冒烟假失败记成失败」）。启动期迁移竞态
   （spawner 首轮「数据库表结构尚未初始化」后自愈，排练发现 #4）也被这段
   有界等待自然覆盖——迁移完成前的 spawner 重启循环表现为未就绪，不需要
   额外改动。**默认冒烟零模型调用、零费用**：网关链只做 key 签发/
   吊销/模型清单的接线验证（写 LiteLLM 数据库、不触上游）。`--llm-chain`
   追加真实上游探针（一次文本+一次 1024×1024 生图，生产配置下真实计费，
   与仓库「测试不生图」红线直接相关）——只能运维显式加，探针前静态断言
   计量接线在场：容器内经 python3 输出 JSON 结构化取值（不靠 echo
   拼接/分隔符切分——帧错位与 dash echo 转义在结构上不存在），严格
   单帧协议（stdout 必须恰好一行 METERJSON: 帧，前置/后置 noise、
   多帧、伪造帧全部失败关闭——故意不容忍 banner，闸的严格性优于
   兼容性）+ 8 秒取值看门狗超时（挂起不无限阻塞）；宿主校验
   YX_BUDGET_URL 是 scheme http(s)+非空 host+端口可解析+无
   query/fragment 的 URL 且只含 ASCII 可见字符（0x21-0x7e）、
   YX_BUDGET_TOKEN 非空且同字符集——比真实钩子的 strip 判定更强，
   Unicode 空白/零宽字符/夹心空白/尾随换行全部拒绝；
   断言不过立即非零退出，付费请求零发出。
   「预留+结算计量证据」验证是 billing-gate 的职责（mock 装配零费用，
   `node billing-gate/run.mjs`），按设计独立运行不进发布链路。
   冒烟失败=发布失败（日志如实记录，回滚或修栈需人工定夺）。
6. **发布日志**：`docs/ops/release-log.md`。前置通过后先落一条
   「结果 in_progress」，收尾把同一条原位改写为终态（success/failed/
   aborted）——一次正常发布恰好一条。被 SIGKILL 的发布留下永恒的
   in_progress 行（墓碑，备注带 pid 可对照 lsof/fuser）：行龄过长且
   进程已死 = 发布被杀死，孤儿部署可能已把栈改了一半且无人冒烟——
   栈状态必须人工核实。该文件是服务器本地 append-only 产物：仓库里
   这份是格式锚点，服务器上的条目更多；它和 `.release-lock` 是仅有的
   两个豁免 build-provenance 脏检查的路径（精确路径等值豁免，都是
   运行时状态不进镜像——不豁免则「发布一次树就变脏、永远无法再发布」
   死锁，见 build-provenance.sh 头注）。

回滚仍是「按提交号回滚」：checkout 旧提交再跑 `YX_OPERATOR=<名字> bash release.sh`
（备份自动在回滚前再做一次）。

`bash deploy/cloud/release-selftest.sh` 是离线自测（mock 仓库+桩，不碰生产）：
演示两个发布并发时后者被明确拒绝、kill -9 后的锁行为、备份/部署/冒烟各
失败路径的日志记录。

### 首次部署步骤

```sh
ssh root@211.159.186.39
cd /root/yx-workbench-cloud/deploy/cloud
# 仅首次创建，填好模板中的其他必需配置后再运行部署脚本。
[ -e .env ] || install -m 0600 .env.example .env
bash deploy.sh    # 首次装机用 deploy.sh（备份系统未就位）；此后所有发布走 release.sh
```

首次部署与再发布的分工（2026-12-22 排练修复后写实）：`deploy.sh` 会在
部署时自动生成缺失的四个令牌（`YX_PLATFORM_CONFIG_TOKEN`/`YX_BROWSER_TOKEN`/
`YX_BROWSER_PROXY_TOKEN`/`YX_BROWSER_PROOF_KEY`）并追加到 `.env`，生成
自签通配证书（`caddy/certs/`，两份都在不覆盖、只缺一份拒绝覆盖并报错、
两份都缺才生成），spawner 镜像用的 docker CLI
二进制默认取宿主机 CLI（跨架构场景用 `YX_DOCKER_CLI_BINARY` 显式指定目标
架构的静态 CLI，与 `staging-up.sh` 同一开关语义）。所以**全新机器必须先
跑通一次 `deploy.sh`**——直接上 `release.sh` 会在备份前置被正确拒绝
（没有卷可备份 = 没有备份底牌不部署），这不是故障。

浏览器证明配置验证通过后，`deploy.sh` 继续执行下列步骤。

1. 安装 `/etc/yx/seccomp-bwrap.json`（Path B 自定义 seccomp）；
2. **生成自签通配证书**（caddy/certs/，占位用，下一步被真证书覆盖）；
3. 检查 runsc 注册；
4. 构建实例镜像 `yx-harness:<短SHA>-amd64`（amd64 原生约 7 分钟，内容缓存）；
5. 构建 spawner/study-backend/gateway-front/web-proxy/browser/photo-deck/study-press 并起 compose 栈（含 caddy）；
6. 跑 Spawner 数据库迁移（在运行中的 spawner 容器内执行）；
7. 应用 nftables 租户隔离规则；
8. 打印状态。

### 签发真实证书（DNS-01，不依赖 A 记录）

```sh
./issue-cert.sh            # 生产证书（Let's Encrypt，浏览器信任）
./issue-cert.sh --staging  # 只验证流程时用 staging（不受信）
```

- Token 从 `/etc/yx/dnspod_token.env` 读入容器环境，**不进命令行/日志/git**。
- 签发约 1-2 分钟；成功后覆盖 caddy/certs/ 并自动重启 caddy。
- 证书 90 天。续期：再跑一遍 `./issue-cert.sh`（幂等，临期才真续）；
  或每周 cron：`0 3 * * 1 cd /root/yx-workbench-cloud/deploy/cloud && ./issue-cert.sh >>/var/log/yx-issue-cert.log 2>&1`。
- LE 有速率限制（同域名每周 5 张），不要拿生产模式反复试错；调试用 `--staging`。

### 首次冒烟

```sh
./smoke.sh            # 全链路：注册×2→登录→实例创建→代理→隔离矩阵（云上本地跑，--resolve 本机；零模型调用）
YX_SMOKE_RESOLVE=off ./smoke.sh   # 公网形态（走真实 DNS，需要先加好 A 记录）
./smoke.sh --quick    # 只验网关接线+研学后端（不起实例；零模型调用）
./smoke.sh --llm-chain [--quick]  # 追加真实上游探针（文本+生图各一次，生产配置下真实计费——只在你明确要验证真实上游链路时用）
```

计费门禁（文本/生图/A5/PPT 四条路径的预留+结算证据冒烟，全程 mock 上游零费用，
可在任何有 python3+Redis 的机器上跑）：`node billing-gate/run.mjs`，详见 `billing-gate/README.md`。

### 研学后端的文字模型 key（图像工作台的画面方案 / 视觉规范）

`study-backend` 用 `STUDIO_LLM_*` 三个环境变量接内网网关（`172.32.40.10:4000`），
key 从云上 `.env` 的 `YX_STUDIO_LLM_KEY` 读入，**不进 git、不进日志**。
没配 key 时后端自动退回固定模板，图像工作台照常能用，只是没有 AI 画面方案。

key 是 LiteLLM 的虚拟 key，由 spawner 同一个 master key 签发：

```sh
curl -sS -X POST http://127.0.0.1:9511/key/generate \
  -H "authorization: Bearer $LITELLM_MASTER_KEY" -H 'content-type: application/json' \
  -d '{"key_alias":"study-backend-studio","user_id":"<账号id>","models":["MiniMax-M3.1-Flash"],
       "rpm_limit":60,"max_parallel_requests":4,
       "metadata":{"yanxue_user_id":"<账号id>","purpose":"image-studio-scene-plan"}}'
```

- 网关的预算 hook 按 `user_id` / `metadata.yanxue_user_id` 扣那个账号钱包的积分
  （每次文字调用先冻结 5 分，按实际 token 用量结算，每百万 token 50 分）。
  **所有用户的画面方案都会扣这个账号的钱**——
  当前绑的是管理员账号；要换成「谁用谁付」需要每个用户各签一把 key 并由后端按请求转发。
- 不再签发静态日预算。确认积分预留的 YX_BUDGET_TOKEN 已配置。
- 改了 `.env` 后必须 `docker compose -f docker-compose.yml --env-file .env --env-file release-manifest.env up -d study-backend`
  重建容器（`restart` 不重载 `.env`）。

### 邀请内测用户

```sh
./invite.sh --note "张三 研学A机构" --days 7
# 输出形如：YX-XXXX-XXXX-XXXX（只显示一次，逐个私发）
```

把入口 **`https://app.anxinban.art:9500`** 和邀请码发给用户即可。
首访有证书警告说明证书链没配好（真证书签发后不应再有）——按排障速查处理。

管理员（查看用户/停用/删除）：注册一个账号后执行——

```sql
docker exec -it yx-cloud-spawner-pg-1 psql -U yx -d yx_spawner \
  -c "UPDATE users SET role='admin' WHERE lower(username)=lower('你的用户名');"
```

然后访问 `https://app.anxinban.art:9500/admin`（运营控制台 v1）：

| 板块 | 路径 | 内容 |
|---|---|---|
| 用户 | `/admin` | 列表（角色/租户/实例/今日花费）、停用（踢下线+停实例）、删除（含审计） |
| 邀请码 | `/admin/invites` | 生成（次数/天数/备注）、列表（使用状态）、撤销 |
| 实例 | `/admin/instances` | 运行中实例（闲置时长/内存/活跃连接）、强制回收（保留数据） |
| 用量 | `/admin/usage` | 每用户当日+累计：文本 token（LiteLLM 账本）、生图张数（Redis 计数）、花费；全局汇总 |

用量面板数据源：spawner 直连 litellm-pg（只读）与 image-quota Redis
（`YX_REDIS_URL` / `YX_LITELLM_DATABASE_URL`，compose 已注入）。
生图「累计」从 v1 部署起开始计数（新增永久累计键），此前历史没有留存，如实显示。

用户侧账号页（`/`）：工作台入口——实例状态、创建/启动按钮（含等待加载态）、
「进入工作台」跳转实例子域。该页面是唯一放宽 CSP（`script-src 'unsafe-inline'`
+ `connect-src 'self'`）的页面，用于同源轮询实例 API；登录/注册/管理页仍是无脚本 CSP。


### 预发环境（staging，2026-12-21 工作包 1-5）

预发是**同一台机上的第二个 compose 项目**（`yx-staging`），与生产（`yx-cloud`）
同时运行互不影响。它存在的理由（架构计划问题 4）：没有预发时所有变更只能
在生产机上首次以真实形态运行——预发让「整栈起得来、冒烟过得了」这件事在
生产部署之前就能验证。

> ⚠️ **安全边界实话（2026-12-22 工作包 2-2 收口后）**：预发与生产 spawner
> 都**不再**挂载 `/var/run/docker.sock`——全部 Docker 操作经各自栈的
> docker-api-proxy（正向白名单 sidecar，owner 固定，跨 owner 操作拒绝/隐藏）。
> 拿到预发 spawner 执行权**不再**等价宿主 root，也动不了生产对象。
> **残余风险如实登记**：①两栈共享同一个宿主 daemon，代理代码自身的漏洞
> （白名单绕过）仍是共用通道；②spawner 仍持 LITELLM_MASTER_KEY/平台签名密钥
> 等运营必要密钥（与 docker 降权无关）。预发机器的信任等级仍按生产对待，
> 但「预发被打穿即宿主 root」这条已关闭。

**不是**独立机器、不是第二份 compose 文件：预发复用同一个
`docker-compose.yml`，隔离全部来自插值变量偏移（生产默认值逐字节不变，
`scripts/check-compose.mjs` 检查 12 双向断言）。隔离面：

| 面 | 生产 | 预发 | 机制 |
|---|---|---|---|
| compose 项目 | `yx-cloud` | `yx-staging`（CLI `-p`，覆盖文件内 `name:`） | 容器/卷自动带项目前缀 |
| 端口 | `443:9500`、`9500:9500`、`127.0.0.1:9511` | `127.0.0.1:19443/19500/19511` | `YX_CADDY_*PORTMAP`/`YX_LITELLM_ADMIN_PORT`。**预发只绑回环**，不占公网 |
| 网络 | `yx-tenant-net` 等，`172.32.40.0/24` | `yx-staging-*-net`，`172.32.41.0/24` | `YX_NET_PREFIX`/`YX_TENANT_IPBASE`（实例的静态 IP 直连地址随插值走） |
| 数据卷 | `yx-cloud_*` | `yx-staging_*` | compose 项目前缀，数据库/业务数据天然隔离 |
| 宿主配置 | `/etc/yx` | `/var/lib/yx-staging/etc` | `YX_HOST_ETC` 等。预发 `provider-upstream.env` 每次 up 强制重写为 mock 值 |
| 密钥/会话 | `.env` | `.env.staging` 全量生成物 | `.env.staging` 每次 init/up 由 `staging-env-write.py` 分类强制重写：结构强制偏移 / 密钥独立随机（固定于 `.env.staging.secrets`）/ 付费端点强制 mock / A5 强制清空 / 只有白名单旋钮保留用户值。复制生产 `.env`、手改、dotenv 异形（export/空格/引号/引号值+行尾注释）全部被纠正，重复键末行生效+警告，语法畸形拒绝启动。穷举归类表 99 键（base compose 97 个插值〔已含 COMPOSE_PROFILES〕+ handbook overlay 独有 2）见 `staging-env-write.py --print-table`。**`.env.staging.secrets` 信任边界**：它是 pin 密钥的唯一持久权威输入——升级前要为保住密钥预建它时，**只能从旧预发生成物复制，绝不能从生产 `.env` 复制**（那样预发与生产共享会话/JWT/浏览器证明签名密钥，隔离失效）；生成器对内容与生产是否不同不做校验，边界靠这条纪律。后加载的清单是**预发独立文件 `release-manifest.staging.env`**（镜像行继承生产共享清单、keydir 恒为关闭态占位，预发绝不直接消费生产共享清单——生产 A5 激活态清单的绝对密钥目录会被拒绝）；`compose_isolated` 每次调用前白名单强制校验（只允许 8 个镜像行 + `YX_A5_KEYDIR_BIND_SOURCE`，且 keydir 值必须逐字符等于 `./a5-vkey-placeholder`，其他键/值出现即 fail-closed 拒绝）|
| 实例 | `yx-inst-*` 接入 `yx-tenant-net` | 同型命名接入 `yx-staging-tenant-net` | 实例命名池跨项目共享（已知妥协）；**归属按 owner 标签判定**（见下） |
| 实例归属标签 | `yx.spawner.owner=yx-cloud` | `yx.spawner.owner=yx-staging` | `YX_INSTANCE_OWNER`（spawner 给自建实例容器与卷打标签；**对账清理只动自己 owner 的容器**，另一栈的容器绝不回收）。**存量兼容**：无 owner 标签的容器视为默认 owner `yx-cloud`——生产升级后老实例被原样收养，预发 spawner 永不碰无标签容器。⚠️ 卷面如实声明见下文「卷生命周期」——owner 标签在卷上目前只写不读 |

**owner 标签是双栈共存的生死线**：spawner 启动对账（reconcile）语义是
「我管理的容器里，凡是 DB 里没有行的，一律删除」。双栈同机时若只看
`managed=true`，任何一栈重启都会把另一栈的实例当孤儿删光。owner 过滤
保证：yx-cloud 的对账只看得见 yx-cloud（含无标签存量），yx-staging 只看
得见 yx-staging。

**卷生命周期（如实声明，2026-12-21 二审 P2）**：owner 标签在卷上**只写
不读**——对账只清理孤儿容器，不回收任何卷；孤儿容器被清理后其卷作为
孤儿残留（数据安全优先：宁可残留不可误删）。升级前已存在的卷不补标签；
`removeVolume` 不做 owner 校验（其全部调用点只来自本库实例行或本次创建
的回滚对象，不存在按标签扫描清理的路径）。孤儿卷清理由运维定期处理
（`docker volume ls --filter label=yx.spawner.managed=true` 盘点，按 owner
标签归属判断）。对账回收卷如果将来要做，应只对「owner 明确匹配本栈且
无任何容器引用」的受管卷保守回收，存疑一律保留。

**镜像与生产同源**：预发与生产读同一份 `release-manifest.env`（标签=提交号
批次标签），预发验证的就是生产将跑的镜像。「先预发后生产」的发布工作流：

```sh
cd /root/yx-workbench-cloud/deploy/cloud
bash staging-up.sh --init      # 仅首次：生成 .env.staging 与 /var/lib/yx-staging 宿主树
bash staging-up.sh --build     # 按提交号构建（与 deploy.sh 同一批标签）并起栈
bash staging-smoke.sh          # 完整冒烟（注册→实例→代理→隔离矩阵），mock 上游零费用
# 冒烟通过后跑生产 deploy.sh——它重建同一批标签镜像（缓存全命中，秒级）并滚动
bash deploy.sh
```

**日常启停**：首次在全新机器上跑 `staging-up.sh`（不带 `--build`）时，
`release-manifest.env` 与 `release-manifest.staging.env` 都不存在会被拒绝——
这是预期状态不是损坏：先 `bash staging-up.sh --build` 构建预发清单即可。
`bash staging-up.sh`（起/更新，镜像沿用上次构建记录）；
`bash staging-down.sh`（拆栈保数据）；`bash staging-down.sh --full`（连卷和
宿主配置树一起删）。`staging-up.sh --build` 结束后实例镜像标签写在
`staging-up.last-instance-image`（服务器本地，不进 git），后续不带 `--build`
的起栈自动沿用。

**预发冒烟**（`staging-smoke.sh`）：生产同款 smoke.sh 经环境变量切换到预发
项目（`YX_SMOKE_PROJECT/IPBASE/NET/PORT/ENV_FILE`，生产默认值不变）。
`--quick` 无实例层；`--skip-l2` **只**跳过依赖 nftables 的实例间二层
互访断言（bwrap/seccomp 用例与 nftables 无关，任何模式下都照常执行）——
且 SKIP 输出会如实写明「预发无 nftables，实例二层互访未隔离」。
⚠️ **预发冒烟通过不能替代生产的二层验证**：未跳过的完整 smoke（含二层
矩阵）必须在生产发布窗口内跑一遍——预发有意不配 nftables（见下），它
永远证明不了生产的二层隔离。

**有意不做 / 已知限制**：

- **nftables 二层白名单预发不适用**：表名 `bridge yx_tenant` 全局唯一
  （`deploy/security/nftables` 模板硬编码），预发应用会覆盖生产规则——
  属范围外问题（该目录不在本工作包范围）。预发的实例互访隔离只有
  internal 网络一层；smoke 里只有 nftables 用例受 `--skip-l2` 影响，
  bwrap/seccomp 用例照常执行。修它需要先参数化表名（连同 verify 脚本），
  建议单独立项。
- **litellm 配置预发是独立副本**：litellm 的 config/hooks 挂载走
  `YX_HOST_GATEWAY_DIR` 插值——预发指向宿主树里的副本（`staging-up.sh`
  首次从仓库播种，之后不覆盖）。这样预发管理台改模型/价格写的是预发副本，
  重启即生效，仓库与生产配置不受污染；生产默认值 `../gateway` 渲染逐字节
  不变。代价：仓库网关配置的改动不会自动流进已存在的预发副本——改动后
  手工删除 `$YX_STAGING_HOST_ROOT/gateway` 再 `staging-up.sh` 重新播种。
- **A5 付费试点强制不承载**：`YX_A5_PILOT_ON`/`COMPOSE_PROFILES` 及全部
  `YX_*A5*` 密钥与开关在 `.env.staging` 生成时被强制清空——复制生产 `.env`
  也无法激活 a5-pilot（二审阻断项实测场景的直接修复）。预发渲染恒为 13
  个服务；付费 LLM/搜索/RAG 上游端点强制 mock 值。
- **证书复用生产的自签证书**（`./caddy/certs` 只读共享）：预发访问一律
  `curl -k`/`--resolve` 本机形态，不签独立证书。`staging-up.sh` 每次运行
  会在证书缺失时按与 `deploy.sh` 相同的配方（`lib-certs.sh` 唯一事实源）
  自签补齐——全新机器「先预发后生产」不会再出现 caddy 永远 Restarting
  （2026-12-22 排练发现 #1）；已存在不覆盖，不触碰生产激活的真证书。
  **生成条件是三态的**：两份（wildcard.crt + wildcard.key）都不在/为空才
  生成；两份都在就不碰；**只缺一份（半残留）时拒绝覆盖、明确失败**——
  预发与生产共享证书目录，生产真证书若只剩一半，静默重签会把尚存那份
  也换成自签。半残留时报错点名缺哪份，人工核实缺失原因后恢复，或确认
  两份都可以重签再删掉现存那份重跑。
- **内存开销**：预发全套常驻服务实测常驻约 1.9GB（工作包验证实测；
  mem_limit 上限合计更高但通常不触及），实例另计（每个约 150-250MB）。
  `YX_PREWARM_SIZE=0`、`YX_MAX_INSTANCES=4` 已在
  `.env.staging` 默认调低；内存紧张的生产机考虑闲时 `staging-down.sh`。
- **预热池与实例命名**：实例名跨项目不区分（`yx-inst-<随机>`），这是既有
  命名设计；`staging-down.sh` 按网络归属 + `yx.spawner.managed` 标签双重
  识别（基建容器也接入 tenant-net，只按网络会误伤——已修复），不会误删生产实例。

**什么必须在预发验证**（发布工作流建议）：compose 链改动、镜像构建链改动、
spawner 迁移/实例生命周期改动、网关/计费接线改动、新服务加入。纯插件
（实例镜像内）改动可以直接滚动实例验证，不必走整栈预发。

**混合架构验证机复现步骤**（2026-12-21 实证环境：macOS arm64 上的 Lima vz
VM，6C/8G，docker + QEMU binfmt）。验证机架构与生产不同（arm64）时：

```sh
export YX_TARGET_PLATFORM=linux/arm64          # 大部分服务原生构建/运行
export YX_INSTANCE_START_TIMEOUT_MS=120000     # QEMU 仿真下实例启动慢
# study-backend/study-press 是 amd64-only（ncnn wheelhouse x86_64），
# 必须用验证叠加层 pin 回 amd64（QEMU 仿真运行）：
export YX_STAGING_COMPOSE_EXTRA=<仓库>/deploy/cloud/validation-overlay-mixed-arch.yml
bash staging-up.sh --init && bash staging-up.sh --build
# prod-sim（yx-cloud 项目）侧用同一个叠加层文件作为 -f 参数。
```

叠加层已入库：`deploy/cloud/validation-overlay-mixed-arch.yml`（仅验证用途，
永不用于生产；生产 amd64 机器上不需要它）。注意 QEMU 仿真只验证编排/隔离
语义，不代表生产性能；runsc（gVisor）在仿真下不可用属于已知限制。

⚠️ **跨架构验证的边界写实**（2026-12-22 Lima arm64 排练实证）：gVisor runsc
**不做架构模拟**——它只是内核拦截层，实例镜像的 CPU 架构必须与宿主一致
（或依赖 QEMU binfmt 全仿真，那只覆盖 amd64-only 服务自身，覆盖不了
实例层的 runsc 链路）。所以 arm64 验证机上能验证的**只有 quick 层**：
栈健康、网关接线、研学后端、compose 编排/隔离校验。**实例层（实例创建、
bwrap/seccomp、实例间网络二层）在 arm64 验证机上不可验证**——实例镜像
是 amd64 而 runsc 不做架构模拟，这条链只能在生产 amd64 实机上验证。
不要在发布验证清单里写「arm64 预发验证实例层」这种做不到的承诺。

## 一·五、实例镜像盘点的正确口径（运行态兼容门槛，2026-12-22）

凡是「换实例镜像」或「撤 spawner 侧实例兼容层」的发布，上线前的实例盘点必须按
下面的口径做。只看 `docker ps` 的镜像 tag 或只查数据库都会漏，原因有三：

1. **`instances` 表没有镜像列**。`migrations/001_init.sql` 的实例行只存
   `container_id`；镜像要以容器为准：`docker inspect <container_id>`
   的 `.Image`（运行时 digest，containerd 存储里是 `sha256:…`）与
   `.Config.Image`（创建时用的标签）。盘点脚本必须逐行 `container_id` →
   inspect，不得用 `docker ps` 的 tag 列代替——无标签镜像（只剩 digest 的）
   在 ps 里显示 `<none>` 或旧 tag，会被误读。
2. **canary pin 用户不受 `.env` 的 `YX_INSTANCE_IMAGE` 约束**。spawner 在
   `instances/manager.ts` 里用 `pin.imageId` 覆盖实例镜像（`pin.userId` 命中
   该实例用户时）；pin 又常是不可变 digest（`docker-runtime.ts` 对 `sha256:`
   pin 用 `--pull=never` 并核对实际 imageId）。只改 `.env` 滚动对被 pin 的
   用户**完全无效**——他们的实例盘点要按 pin digest 单独列出、单独处理。
3. **预热池实例创建时就固定用当前 `YX_INSTANCE_IMAGE`**，认领时容器/镜像原样
   继承（重建不可变）。撤兼容层时预热池里的旧镜像实例会原样发给下一个新用户，
   必须显式回收重建（admin reclaim；回收/重建保留卷语义不动），不能假设它
   「反正没人用」。

**撤在线兼容层的两步顺序不可合并**（实例镜像内构建期修复与 spawner 在线改写
是同一个修复的两份实现）：第一步先滚实例镜像——新镜像自带构建期补丁，
此时 spawner 在线补丁对新实例本就不命中；第二步再重建 spawner 撤在线分支。
同一次上线两步一起做，归因不清且窗口期内的旧实例既没滚到新镜像、又失去在线补丁。

**收敛判定**：实例镜像已带构建期修复 ⇔ 镜像内 layout bundle 含标记：

```sh
docker run --rm --entrypoint sh <镜像> -c \
  'grep -c "yx-smooth-drag-v2" /opt/harness/runtime/node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js'
# 输出 >= 1 即收敛；0 或 grep 报错即未收敛，须按获批窗口 stop→ensure 滚动（卷保留）
# 或书面记录接受退化（拖拽退回每帧全屏重排——性能退化，非功能错误）。
```


## 二、回滚

| 粒度 | 操作 | 数据 |
|---|---|---|
| 重启栈 | `docker compose -f docker-compose.yml --env-file .env --env-file release-manifest.env restart` | 保留 |
| 重建某服务 | 按「按提交号回滚」同法重跑 `deploy.sh`（缓存复用，只重建变化层）；**不要**手工 `up -d --build`——build arg `YX_REVISION` 只在 deploy.sh 导出，手工构建 revision label 为空 | 保留 |
| 撤栈保数据 | `./teardown.sh` | 全部保留（卷不删） |
| 完全回滚 | `./teardown.sh --full` | **用户/实例/研学数据全部删除** |

`teardown.sh` 额外做：销毁所有 `yx.spawner.managed` 实例容器与数据卷、
删除 nftables `bridge yx_tenant` 表、复核网络残留。**不卸载 runsc、不恢复
daemon.json、不删 DNSPod token、不删 caddy/certs**。如需彻底清除再手动：

```sh
rm -rf /etc/yx          # seccomp profile + dnspod token（确认不再部署后）
# runsc 卸载见 wave1 文档；daemon.json 改前必须备份
```

### 按提交号回滚（2026-12-21 工作包 1-1 起）

镜像标签就是提交号：`docker inspect <yx-镜像> --format '{{index .Config.Labels "org.opencontainers.image.revision"}}'` 读出完整提交号。
回滚到某一批次 = 回到该提交再跑 `deploy.sh`：

```sh
cd /root/yx-workbench-cloud
git fetch origin && git checkout <完整提交号>     # 镜像标签/清单由该提交决定
cd deploy/cloud && bash deploy.sh                # 重建 yx-*:<短SHA>-amd64 并按缓存复用
# 在线实例按正常流程滚动：用用户会话 POST /api/instances/stop 再 ensure（数据卷保留）
```

镜像不会重名覆盖：同一个提交构建出的标签相同、内容缓存一致，跨批次的镜像并存，
不需要额外保留「上一批镜像 ID」清单——`docker image ls 'yx-*'` 直接对照提交号选择。

## 三、清理（日常维护）

- **实例闲置回收**：Spawner 自动做（`YX_IDLE_STOP_SECONDS=1800`）。
- **孤儿实例卷**：`docker volume ls --filter label=yx.spawner.managed=true`。
- **测试用户清理**：`cleanup-smoke.mjs` 删 `smk/smoke/debug/pub` 开头的用户。
  ⚠️ 已知限制：必须在 spawner **进程内**走 admin API 才有用（out-of-process
  跑这个脚本拿不到进程内密钥缓存，且 destroy 状态会卡住）。正确姿势：
  用管理员账号登录后逐个点删除，或参考 wave2 报告的「清理实操」一节。
- 升级前移除旧预算重置 cron。旧密钥需核对后按正常流程轮换，升级不会修改在用密钥或历史流水。
- **mock 上游日志**：`docker logs yx-cloud-mock-upstream-1`。
- **证书续期**：`./issue-cert.sh`（见上）。

## 四、与生产的差异（如实清单）

| 项 | 内测现状 | 生产应有 |
|---|---|---|
| 上游 | **真实**：MiniMax（api.minimaxi.com）+ creative.tokenfree.dev（2026-12-04 接入）；mock 可用 `./deploy.sh --mock` 切回 | 同左；tokenfree 渠道实际单价待确认（PRICING.md 遗留 1） |
| TLS | **有**：Caddy 9500 + Let's Encrypt（DNS-01/DNSPod） | 备案后迁 443（80/443 现为其他生产占用），证书同法 |
| 域名 | anxinban.art 未备案（HTTPS 绕过 EdgeOne 拦截） | **ICP 备案**（未备案 HTTPS 是观察性事实，随时可能失效） |
| 端口 | 非标准 9500 | 备案后 443 |
| 速率限制 | **标定 v2**：2M TPM / 60 RPM（2026-12-04 返工；首轮 200k/20 误伤已修正，见下注） | 按 M6 容量实测再调 |
| 实例上限 | 10（`YX_MAX_INSTANCES`） | 按 M6 容量实测 |
| spawner 容器 | root 运行（socket proxy 已于 2026-12-22 工作包 2-2 落地：docker.sock 已移出 spawner，经 docker-api-proxy 白名单 sidecar） | 进程降权为非 root 用户 |
| 数据库备份 | 无 | TASK-7.4 |
| 多副本 | 不支持（进程内队列/限流，M3 R5） | DB 租约/Redis |
| 汇率 | 0.1390 占位 | 运营确认固定值（D8） |
| 预算模型 | 单价是占位（D14 未定） | 真实单价表 |
| study-backend | JSONL 单机存储，tenant auth optional | PG + required |
| 日志外送 | 无 | M7.5 监控告警 |

**速率限制标定结论 v2（2026-12-04 返工修正，首轮 200k/20 误伤线上用户）**：

首轮标定只测了「单轮 token 量」，漏了 agentic 工作负载的两个真实形态，上线即误伤：

1. **RPM 60（原 20）**：实测 agentic 串行步速 **~31 req/min**（两组独立测量：
   15 请求/32.6s、25 请求/48.8s）——harness 一轮用户操作是一串工具调用链，
   每链多次 API 请求。20 RPM 在活跃操作时必触发 `[YX:rate_limited] scope=rpm`。
   契约 §2「至少 20 RPM」是最低线不是目标值。60 = 实测峰值 ×2 余量。
2. **TPM 2M（原 200k）**：LiteLLM v3 预扣 = **输入 + 请求 max_tokens**，
   且 harness 显式发 `max_tokens: 131072`——单轮预扣即 ~151k。
   并行/重叠请求预扣叠加，2 个重叠即超原 200k（实测复现：3 重叠 2×429，
   报错形态与线上 `Limit type: tokens. Remaining: 200000` 完全一致——
   剩余额度在拒绝时接近满额正是预扣模型的特征）。实测真实输出 p95 ≈ 600
   token，预扣虚高 ~200 倍是 v3 已知形态，无 per-key 真实输出估算配置，
   运营手段只有放大窗口：2M 允许 ~13 个 151k 预扣重叠。
   wave2 观察到的「预扣失真」在真实链同样成立，只是触发阈值更高。

验证（2026-12-04 真实链）：实例内 20 连发 agentic burst 零 429；
重叠 4×151k 预扣 @2M 全部 200。
若日后再出现「请求太频繁」死循环，先查 `docker logs yx-cloud-litellm-1` 的 429 维度。

## 五、排障速查

| 症状 | 查 |
|---|---|
| 用户打不开入口/被跳转到 dnspod 拦截页 | 走了 `http://`！入口必须 `https://`。浏览器地址栏检查 scheme |
| 证书警告 | 真证书没签上：`openssl x509 -in caddy/certs/wildcard.crt -noout -issuer` 应是 Let's Encrypt；重跑 `./issue-cert.sh` |
| 证书签发失败 | `docker logs`（acme 容器输出在 issue-cert.sh 尾部）；DNSPod token 权限需含「域名解析」；域名 NS 必须在 DNSPod |
| 注册收不到回应 | `docker logs yx-cloud-spawner-1`；`curl -k --resolve app.anxinban.art:9500:127.0.0.1 https://app.anxinban.art:9500/healthz` |
| 实例创建失败 | spawner 日志 `docker create` stderr；`docker images \| grep yx-harness` |
| 对话「请求太频繁」死循环 | LiteLLM TPM 预扣问题（见差异表注）：`docker logs yx-cloud-litellm-1 \| grep 429` |
| 实例互访没被挡 | `nft list table bridge yx_tenant` 计数器；容器 IP 变了必须重跑 `apply-tenant-egress.sh` |
| 实例 DNS 解析失败 | 正常现象：runsc 无内嵌 DNS + internal 网络；实例只用 IP 通信 |
| 内存紧张 | `docker stats --no-stream`；`YX_MAX_INSTANCES` 调低；实例 768MB×N 是主项 |
| 用户删除报 service_unavailable | 密钥吊销幂等性已修（wave2）；旧版本残留用管理员重试即可 |
