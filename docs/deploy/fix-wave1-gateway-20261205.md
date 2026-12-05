# Wave1 修复报告：网关回退 / 错误文案 / 验证墙死循环

- 日期：2026-12-05
- 范围：P0-1（网关 fallback 被白名单误杀）、P1-3（错误文案说人话）、P1-2（验证墙重试死循环）
- 关联：[stress-test-20261205.md](stress-test-20261205.md) §2 P0-1、§5 P1-2 / P1-3
- 部署面：litellm、gateway-front、hooks、web-proxy（均已滚动生效）。harness 镜像**未动**，
  persona 纪律待 W3 集成波（见 §5）。

---

## 1. P0-1 网关主模型抖动 → 回退被白名单拒绝 → 用户看到 AUTH

### 1.1 根因（已复现到具体分支）

LiteLLM 的 `fallbacks` 在主渠道失败后，会把同一个请求以 `<model>-backup` 的
名字再发一次；这个内部请求同样经过 `yanxue_guard.async_pre_call_hook`。旧逻辑只
认识用户可见模型名，于是把 `MiniMax-M3.1-Flash-backup` 判为未知模型：

```text
403 {"error":{"message":"[YX:model_not_allowed] 当前账号没有使用该模型的权限",
     "code":"model_not_allowed","details":{"scope":"model_whitelist",...}}}
错误正文：MiniMax-M3.1-Flash-backup 不属于可用的文本模型
```

实例侧 pi-ai 把 403 归类为 `AUTH`，UI 角标显示「AUTH」，用户看到「请稍后再试」。
所以「上游偶发 500」被包装成了「账号没权限」，且 fallback 永远走不到备用渠道。

### 1.2 修复

`deploy/gateway/hooks/yanxue_guard.py`

- `<model>-backup` 只有在其主模型被放行时才派生放行（`_with_fallbacks` /
  `_is_backup_of`）。任意 `gpt-4o-backup` 仍然 403，白名单没有被放宽成
  「带 backup 后缀都行」。
- 租户边界不变：租户只接触 gateway-front，front 的用户可见模型白名单不含
  `*-backup`；litellm 只绑 `127.0.0.1:9511` 与 egress-net，租户无法直连。

`deploy/gateway/litellm-config.yaml`

- 给 4 个文本模型组加 `model_group_retry_policy`：500 / 503 / 超时各重试 **1 次**，
  `DefaultRetries: 0`。全局 `num_retries` 仍是 0，生图组不在表内，保持「图片不重试、
  不重复计费」的既有约定。

### 1.3 实测证据

**A. 隔离栈（真实 litellm 1.112.1 + 永 500 主渠道 + 正常备用渠道）**

- 主渠道命中次数 2 → 1 次重试 + 1 次原请求，随后切备用渠道，HTTP 200，2.25 s
  （经 gateway-front 调用）。
- 直接请求 `<model>-backup`：旧 hook 返回
  `403 [YX:model_not_allowed] ...（模型 MiniMax-M3.1-Flash-backup 不属于可用的文本模型）`；
  新 hook 返回 200，响应 `model` 为 `MiniMax-M3.1-Flash-backup`，正文 `mock-ok`。
- 流式请求同样由 backup 返回 200。

**B. 云上真实链路（ceshi01 的租户 key，经 gateway-front 172.32.40.10:4000）**

修复后 10 次「你好」（stream、max_tokens=64、`cache: no-cache`）：

```text
fails=0/10   status 全 200   model 全为 MiniMax-M3.1-Flash
耗时 1220–1595 ms；每次 request_id 不同
```

修复前压力测试基线为 2/6 失败（33%），本次 0/10。注意：本次 10 次未触发上游故障，
所以「0 失败」只证明正常路径稳定；fallback 路径本身由 A 组强制故障验证。

**C. 租户直连 backup 仍被拒绝（边界未破）**

```text
POST /v1/chat/completions  model=MiniMax-M3.1-Flash-backup
HTTP 403  x-yanxue-error-code: model_not_allowed  retry-after: 5
{"error":{"message":"[YX:model_not_allowed] 服务临时不可用，已自动重试，请稍后再试",
 "details":{"scope":"model_whitelist","model":"MiniMax-M3.1-Flash-backup","action":"retry"}}}
```

---

## 2. P1-3 错误文案：说人话 + 给下一步 + 保留技术细节

### 2.1 映射层选择

- instance → gateway-front → litellm → hooks 整条链路上，**用户最终看到的是
  gateway-front 生成的 `message`**（hook 的 `FRIENDLY_MESSAGE` 只在绕过 front
  直连 litellm 时才可见）。因此映射表在两个位置同步维护，文案必须一致：
  - `services/gateway-front/src/errors.ts`（租户响应）
  - `deploy/gateway/hooks/yanxue_guard.py`（直连/管理台响应）
- 新增 `details.action`（`retry` / `wait_until_reset` / `sign_in_again` /
  `edit_and_retry` / `retry_or_contact_support`），旧客户端忽略该字段行为不变。
- 可观测性不变：`error.code`、`x-yanxue-error-code`、`x-request-id`、
  `details.scope/model` 全部保留；hook 新增
  `gateway_upstream_error request_id=... yx_code=... original_type=... original_message=...`
  日志，原始异常类型与上游报错文本只进日志、不回显给用户（截断 500 字符）。

### 2.2 映射表（节选）

| 机器码 | 用户文案 | action | HTTP |
| --- | --- | --- | --- |
| `model_not_allowed` | 服务临时不可用，已自动重试，请稍后再试 | retry | 403 |
| `upstream_error` | 模型服务繁忙，请稍后重试 | retry | 502 |
| `upstream_rate_limited` | 模型服务繁忙，请稍后重试 | retry | 429 |
| `queue_timeout` | 当前使用人数较多，请稍候 | retry | 503 |
| `upstream_timeout` | 模型服务响应超时，请稍后重试 | retry | 504 |
| `invalid_api_key` | 登录状态已失效，请重新登录后再试 | sign_in_again | 401 |
| `budget_exhausted` | 今日额度已用完，明日 00:00 重置 | wait_until_reset | 422 |
| `content_policy` | 内容没有通过安全审核，请调整后重试 | edit_and_retry | 422 |
| `internal_error` | 服务开小差了，请稍后重试 | retry_or_contact_support | 500 |

同时修正了 `classify_exception` 的大小写问题：LiteLLM 抛的是 CamelCase
`InternalServerError` / `MidStreamFallbackError`，旧逻辑匹配不到，会落到
`internal_error`（文案「服务异常」）。现在上游 500 正确归为 `upstream_error`。

### 2.3 实测证据

隔离栈把主、备渠道都停掉，经**新版 gateway-front** 请求：

```text
HTTP 502 in 2.99s
x-yanxue-error-code: upstream_error   retry-after: 5
{"error":{"message":"[YX:upstream_error] 模型服务繁忙，请稍后重试",
 "code":"upstream_error","details":{"action":"retry"},"request_id":"req_BZS3..."}}
```

云上真实链路（租户直连 backup）返回的错误信封见 §1.3-C：文案、action、
`retry-after` 均按表输出，原始码保留在 header 与 `error.code`。

---

## 3. P1-2 验证墙重试死循环

### 3.1 根因（云上复现）

web-proxy 把反爬验证页当**成功正文**返回：

```text
POST /v1/tools/fetch  https://mp.weixin.qq.com/s?__biz=...
HTTP 200  engine=browser  fallback=true  耗时 16.7 s  正文 30 字节
"环境异常\n\n当前环境异常，完成验证后即可继续访问。\n\n去验证"
```

模型看到「没有正文」，于是换引擎/换链接继续抓，每抓一次 16–17 秒，形成死循环。
重试是**模型自主行为**（工具本身没有重试），所以需要工具层硬上限 + 提示词纪律
双保险。

### 3.2 修复（`services/web-proxy/src/app.ts`）

1. `detectVerificationWall(content)`：识别微信「环境异常/完成验证后即可继续访问」、
   Cloudflare「checking your browser / cf-browser-verification / challenge-platform」、
   「verify you are human」等；常见词（人机验证/验证码/captcha）只在正文 <1200 字时
   才判定，避免误伤讲安全的文章。另补两条实测形态：标题就是 `Verify`；浏览器引擎
   返回 <80 字且没有标题（镜像站转发验证页时常见）。
2. 命中即返回结构化失败，不再把墙页当正文：

   ```json
   {"error":{"code":"verification_wall","retryable":false,
     "message":"该来源有反爬验证，无法自动读取正文。不要再重试这个链接；请换一个来源，或把正文直接粘贴给我。"}}
   ```

   HTTP 422（不是 5xx，避免实例/LLM 层按「服务故障」再重试）。
3. 工具层硬上限：
   - 命中的 URL 10 分钟内不再真正抓取，重复请求立刻返回同一结论（不再耗 16 秒、
     不再打上游）。
   - **镜像绕路也认得**：实测模型撞墙后会改用 `r.jina.ai/<原链接>`、
     `proxy.corsfix.com/?<原链接>`、`urlreader.vercel.app/?url=<编码原链接>`、
     `api.allorigins.win/raw?url=...`。代理现在把路径/query 里嵌套的 http(s)
     链接都解出来，按「host + path + 排序查询串」比对已记录的墙，命中即拒绝
     （实测第三次镜像请求 11 ms 返回，不再出网）。
   - 同一客户端 10 分钟内第 3 次撞墙 → 429 `verification_wall_budget`：
     「已连续遇到反爬验证，自动抓取暂时停用。请直接把正文粘贴给我，或换一个能打开
     的来源。」即「最多重试 1–2 次必须收尾」。只拦被墙的链接，其他来源照常可抓。
4. 提示词纪律（`plugins/study-material-design/cordis.patch.yml` 的 persona）：
   「网页打不开、被要求人机验证或内容为空时，最多换一个来源再试一次；仍不行就立刻
   停下，告诉用户『该来源有反爬验证，建议换来源或手动粘贴正文』，不要反复重试同一个
   链接，也不要换成别的链接继续试。」

### 3.3 验证

- 单测 23/23 通过（新增 6 条）：HTTP 路径验证墙 422、重复链接不再打上游、
  镜像（路径/query 嵌套）同样拦截、浏览器路径连续撞墙后 429、
  极短无标题/标题 Verify 判定、正常长文章不误判。
- 云上直连 web-proxy（ceshi01 实例 IP）：
  - 修复前：`HTTP 200`、`engine=browser`、16.7 s、30 字节「环境异常」页面。
  - 修复后：`HTTP 422 verification_wall`、2.33 s、`retryable=false`；
    同一链接再次请求 429（4–11 ms，完全不出网）。
- **云上真实 UI 实测（ceshi01，研学 Agent，MiniMax-M3.1-Flash）**：
  发同一篇公众号链接，**21.1 秒结束，工具调用 5 次**（3 次 `yx_web_fetch` +
  2 次 `yx_web_search`），不再无限换镜像重试。web-proxy 审计：

```text
13:11:57 fetch 原文链接           422 verification_wall        2331 ms
13:11:59 fetch 原文链接           429 verification_wall_budget  2491 ms
13:12:00 fetch r.jina.ai 镜像      429 verification_wall_budget    11 ms
13:12:06 fetch 原文链接           429 verification_wall_budget     4 ms
13:12:08 fetch r.jina.ai 镜像      429 verification_wall_budget     4 ms
（另有 2 次 yx_web_search 成功）
```

- **但用户所见还不是一句结论**：当前实例镜像还是 W2（不含 §3.2-4 的 persona
  纪律），模型在工具被拒后把 `WEB_PROVIDER_ERROR` 直接抛给界面。21 秒和 5 次
  调用这两个硬指标已达标，最后那句「该来源有反爬验证，建议换来源或手动粘贴正文」
  要等 persona 随 W3 集成镜像上线后复测；复测项：同样的链接，模型应直接用这句
  话回复用户而不是显示错误。

---

## 4. 改动清单

| 文件 | 内容 |
| --- | --- |
| `deploy/gateway/hooks/yanxue_guard.py` | backup 别名放行、错误分类修正、human 文案 + action、失败日志 |
| `deploy/gateway/hooks/test_yanxue_guard.py`（新增） | 13 条白名单/分类/文案单测 |
| `deploy/gateway/litellm-config.yaml` | 文本模型组 `model_group_retry_policy` 重试 1 次 |
| `services/gateway-front/src/errors.ts` | 文案、action、RETRYABLE 调整 |
| `services/gateway-front/test/front.test.mjs` | +2 条（backup 边界、上游 5xx 信封） |
| `services/web-proxy/src/app.ts` | 验证墙识别 + 422 + 镜像解嵌套 + URL/客户端双重硬上限 |
| `services/web-proxy/test/proxy.test.mjs` | +6 条验证墙用例 |
| `plugins/study-material-design/cordis.patch.yml` | persona 抓取纪律（需镜像重建才生效） |

测试结果：hook 13/13、gateway-front 37/37、web-proxy 23/23。

## 5. 部署状态与遗留

**已滚动生效（云上 `/root/yx-workbench-cloud`）**

- `deploy/gateway/litellm-config.yaml`（挂载）→ litellm 重建并启动成功，备份别名已注册。
- `deploy/gateway/hooks/`（挂载）→ 随 litellm 重建生效。
- `services/gateway-front` → 镜像 `yx-gateway-front:wave2` 重建，容器已替换；
  仅重建/重启 `gateway-front` 与 `litellm`（`--no-deps`），未触碰任何实例、
  spawner、study-backend、harness 镜像。

- `services/web-proxy` → 镜像 `yx-web-proxy:search-20261205` 重建，
  `yx-cloud-web-proxy-1` 已滚动重启（协调人授权；只影响搜索/抓取数秒）。
  P1-2 服务端修复已生效。

**待集成（协调人已确认由 W3 集成波带上）**

- `plugins/study-material-design/cordis.patch.yml` 的 persona 抓取纪律已提交，
  本 worker 不建镜像。等 W3 重建镜像后生效，并复测「发公众号链接 → 直接给出
  换来源/粘贴正文的结论」。未改任何实例容器。
