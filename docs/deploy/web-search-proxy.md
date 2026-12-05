# 实例搜索/抓取：网关内网代理（2026-12-05 上线）

> 目标：用户实例内能真实搜索网页、抓取网页正文，而实例本身仍然**零外网、
> 零上游密钥**。做法是复刻本机 `~/.dsh/profiles/web/cordis.patch.yml` 里
> `web-search-deepseek` 的模式——插件 baseURL 指向网关侧代理，代理持有密钥
> 并出公网；只是云端把「本机 magpie 3425」换成了我们自己的 `yx-web-proxy`，
> 上游换成 DeepSeek Search / Fetch API。

## 1. 架构

```
实例容器（yx-tenant-net，internal，无默认路由）
  dsh web-deepseek-api 插件（deepseek-search-api / deepseek-fetch-api）
    │  Bearer <平台统一令牌>
    ▼
yx-cloud-web-proxy-1   172.32.40.12:8099   （tenant-net + egress-net）
    ├─ 搜索/轻量抓取：Bearer <DEEPSEEK_API_KEY>（只在容器 env，来自 /etc/yx/）
    │    ▼
    │  DeepSeek Search / Fetch API  https://api.deepseek.com/v1/tools/*
    └─ JS 页面兜底：POST /browse → yx-cloud-browser-1:8097（内网 Chromium）
         浏览器无默认路由，页面流量经 web-proxy:8098 CONNECT 代理出网
```

JS 渲染页的兜底、浏览器服务的选型/内存/安全见
**`docs/deploy/web-browser-proxy.md`**。

- 实例侧：`YX_WEB_PROXY_BASE` + `YX_WEB_PROXY_TOKEN` 由 Spawner 注入；
  令牌与平台模型/插件分发令牌同一个值（`YX_PLATFORM_CONFIG_TOKEN`），
  实例里**没有** `DEEPSEEK_API_KEY`。
- 网络：web-proxy 在 tenant-net 有固定 IP `172.32.40.12`，nftables
  `bridge yx_tenant` 显式放行实例 ↔ `$SEARCH_IP`；其余二层流量仍拒绝。
- 公网：只有 web-proxy（以及 gateway-front/litellm 等原有成员）接
  egress-net；实例的默认路由仍然不存在。

## 2. 插件调用协议（代理实现的三种入口）

实例当前 profile（`deploy/profiles/study-lite/cordis.patch.yml`）使用
`deepseek-search-api` + `deepseek-fetch-api`，端点由插件拼成：

| 操作 | 方法/路径 | 请求体 | 响应 |
|---|---|---|---|
| 搜索 | `POST /v1/tools/search` | `{query, count, need_content:false, ori_question?}` | `{results:[{url,title,snippet,summary?,date}]}` |
| 抓取 | `POST /v1/tools/fetch` | `{url, engine?: "auto"\|"http"\|"browser"}` | `{content, engine?, fallback?, title?, finalUrl?}` |
| 强制浏览器 | `POST /v1/tools/browse` | `{url, timeoutMs?}` | `{content, title, finalUrl, engine:"browser"}` |

抓取的 `engine` 默认 `auto`：先走 DeepSeek Fetch；正文少于 300 字符或命中
JS 壳特征时自动改走浏览器，并在响应/审计里标 `engine:"browser"`、
`fallback:true`。实例插件当前只传 `{url}`，所以 Agent 无需改工具参数。

另外实现了 `POST /v1/messages`（Anthropic Messages + 原生
`web_search_20250305` server tool），与 `web-search-deepseek` 插件的
报文兼容：从最后一条 user 文本里取搜索词，返回
`web_search_tool_result` + 带 `citations` 的 `text` 块。若以后要把实例
切回 `web-search-deepseek`，baseURL 配 `http://172.32.40.12:8099/v1` 即可。
当前不优先用它：Messages 形态把搜索包在一次模型调用里，慢且费 token
（与 profile 里原有的警告一致）。

### 2.1 工具名必须避开 LiteLLM 的保留名（2026-12-05 实测）

实例的模型请求走 `gateway-front → LiteLLM /v1/messages → Responses API`。
LiteLLM 把 `web_search` / `web_fetch` 视为 **hosted web tools**；当请求里
同时有这两个函数工具时，上游 MiniMax 会收到重复的 `web_fetch`，整个请求
400：`duplicate tool name "web_fetch"`。

处理：镜像构建期用 `deploy/images/harness/patch-tool-web.mjs` 把
`dsh-tool-web` 的模型侧工具名改成 `yx_web_search` / `yx_web_fetch`。
代理端点、执行逻辑、审计、UI 工具面板都不变，只是模型看到的工具名多了
`yx_` 前缀。单独用 `web_search` 或单独用 `web_fetch` 不触发，但同时启用
搜索+抓取必然触发，所以两个都改名。若上游 LiteLLM 以后修复该行为，可以
删掉这个构建期补丁。

另外，`dsh-web-deepseek-api` 0.2.x 的配置字段是
`searchBaseURL` / `searchApiKeyEnv` / `fetchBaseURL` / `fetchApiKeyEnv`；
旧的 `baseURL` / `apiKeyEnv` 仍能加载但**不生效**，会让 provider 在该
模型路由上被认为没有凭据，`tool-web` 随后把两个工具从模型请求里撤下
（表现为“会话里根本没有联网搜索”）。profile 已改用新字段名。

## 2.2 直连 provider 必须物理关闭（2026-12-05）

`study-lite` profile 显式 `- id: web-fetch-http disabled: true`：实例没有
外网/DNS，匿名直连 provider 一旦被选中只会给出 `EAI_AGAIN`，看起来像
「抓取坏了」。抓取只允许 `deepseek-fetch-api`；代理不可用时
`tool-web` 会显式报 `configured web provider "http" is not registered`，
不会静默回落直连。

这条不是多余防线：2026-12-05 曾因入口脚本把旧 profile 整份追加、旧副本里
`fetchProvider: http` 覆盖了新默认值，真实 Agent 静默走了直连。修复与实测
见 `docs/deploy/evidence-proxyfix-20261205/`。

## 2.3 与浏览器的分工

| 场景 | 走哪条 | 说明 |
|---|---|---|
| 搜索关键词 | `/v1/tools/search` → DeepSeek Search | 不经过浏览器 |
| 普通静态页/正文 | `/v1/tools/fetch` auto → DeepSeek Fetch | 快、便宜（约 ¥0.008/次） |
| JS 渲染页/薄内容 | 同一接口，自动降级到 Chromium | Agent 无感；审计 `engine=browser` |
| 明确知道是 JS 页 | `/v1/tools/fetch` 传 `engine:"browser"` 或 `/v1/tools/browse` | 跳过轻量抓取 |
| 登录态/反爬站点 | 仍可能失败 | 浏览器不带 cookie/账号 |

原则：能轻量抓就不开浏览器；浏览器是重页面兜底，不承担搜索。浏览器自身
不产生上游 API 费用，但占内存/CPU；DeepSeek Fetch 反之。

## 3. 认证与审计

- 认证：`Authorization: Bearer <token>` 或 `x-api-key: <token>`，
  与 `YX_PLATFORM_CONFIG_TOKEN` 做常量时间比较；未配置令牌时业务接口
  返回 503，`/healthz` 除外。
- 审计：stdout + `/var/log/yx-web-proxy/audit.jsonl`（named volume），
  每行字段：`ts / client(来源 IP) / op / query 或 url / count / status /
  ms / upstreamStatus / errorCode`；抓取另有
  `engine(deepseek|browser) / fallback / bytes / title / finalUrl`。
  **不记录响应正文、请求头、令牌**；
  搜索词截 512 字符、URL 截 2048 字符。
- 实例身份：代理只看到 tenant-net 来源 IP；需要定位到具体实例时，用
  Spawner 数据库里 `instances.container_ip` 反查。

## 4. SSRF / 滥用防护

抓取目标在转发上游前做一遍检查（`services/shared/ssrf.ts`）：

- 只允许 `http` / `https`，URL ≤ 2048，禁止 URL 内嵌账号密码；
- 拒绝 `localhost`、`*.localhost`、`*.local`、`*.internal`、
  `metadata.google.internal` 等保留主机名；
- IPv4/IPv6 字面量按私网段判断（127/8、10/8、172.16/12、192.168/16、
  100.64/10、169.254/16、::1、fc00::/7、fe80::/10 等）；
- 域名先做 DNS 解析（A/AAAA），任一解析结果为私网即拒绝；解析失败按
  失败关闭处理，避免 DNS 重绑定式绕过；
- 搜索词 ≤ 512 字符、`count` 夹在 1–20、请求体 ≤ 32 KB、上游响应 ≤ 5 MB；
- 每个实例 IP 120 次/分钟，全局上游并发 16；超限返回 429。

## 5. 上游与费用

- 上游：DeepSeek 官方 Search / Fetch API（`api.deepseek.com/v1/tools`）。
- 密钥：`/etc/yx/deepseek.env`（0400 root）→ deploy.sh 合成
  `/etc/yx/search-upstream.env` → 只通过 `env_file` 注入 web-proxy。
- 费用：2026-12-05 实测 DeepSeek 余额从 **¥9.57 → ¥9.53**，新增约
  **¥0.04**。当天代理成功转发 3 次搜索 + 2 次抓取（5 次上游调用），
  控制台没有单次账单可拆，按次数估算约 **¥0.008/次**。已按「会计费」
  设计限流、条数上限与审计；后续若要控成本，优先降 `count`、限制
  每实例 RPM，或换自建搜索服务。
- 若换上游：只改 `YX_SEARCH_UPSTREAM_BASE` 与 `/etc/yx/deepseek.env`，
  重启 `yx-cloud-web-proxy-1`；实例侧无需改动。

## 6. 部署步骤（云上）

```sh
# 1) 上游密钥（只在这台机器）
#    /etc/yx/deepseek.env: DEEPSEEK_API_KEY=sk-...
cd /root/yx-workbench-cloud/deploy/cloud
# 2) 实例镜像带新 profile（web 指向代理）
sed -i 's|^YX_INSTANCE_IMAGE=.*|YX_INSTANCE_IMAGE=yx-harness:search-20261205|' .env
BUILD_HARNESS=1 ./deploy.sh
# 3) 新实例才会用新镜像；旧实例等闲置回收或按需重建（数据卷保留）
```

`deploy.sh` 会：生成 `/etc/yx/search-upstream.env`、构建
`yx-web-proxy:search-20261205`、把 web-proxy 起在 tenant-net `.12`、
nftables 白名单加 `--search yx-cloud-web-proxy-1`。

## 7. 验证与回归

```sh
# 代理自身（从容器内网访问，不需要实例）
docker exec yx-cloud-spawner-1 node -e '
const token=process.env.YX_PLATFORM_CONFIG_TOKEN;
fetch("http://172.32.40.12:8099/v1/tools/search",{method:"POST",
 headers:{authorization:"Bearer "+token,"content-type":"application/json"},
 body:JSON.stringify({query:"北京研学",count:2})}).then(r=>r.text()).then(console.log)'

# 实例内：搜索 + 抓取（真实插件链路，见报告里的 agent 提示词）
# 安全回归：实例内直连公网/元数据/其他实例仍应失败
docker run --rm --network yx-tenant-net --entrypoint node yx-harness:search-20261205 -e '...'
```

## 8. 回滚

- 只回滚插件：`deploy/profiles/study-lite/cordis.patch.yml` 把
  `fetchProvider` 改回 `http`、去掉 `web-deepseek-api` 段，重建实例镜像。
- 只停代理：`docker compose ... stop web-proxy`，实例搜索/抓取立即失败，
  其余功能不受影响。
- 回滚 nftables：重新执行 `apply-tenant-egress.sh`（不带 `--search` 时
  默认容器名 `web-proxy` 仍会解析；如容器已删，用旧模板/旧脚本）。

## 9. 已知边界

- 抓取由 DeepSeek 服务端执行：个别站点在服务端抓不下来（与 profile 原
  注释一致），但 baike.baidu.com 实测正常；实例侧不会因此获得外网。
- 所有实例共享一个上游密钥与平台令牌；按来源 IP 限流足以覆盖内测规模，
  正式多租户若需按用户配额，应把请求带上租户/实例标识并接积分体系。
- 审计里没有租户 ID（插件协议不携带）；需要按实例归属时应查 Spawner
  的 `container_ip`。
