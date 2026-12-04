# Wave2 云上部署冒烟报告（2025-12-04）

> 任务：Wave2 全栈上云——研学工作台云上部署冒烟（10 实例内测目标）
> 目标机：root@211.159.186.39（腾讯云 Rocky Linux 9.4，4 核 15GB）
> 分支：task/cloud-wave2 ｜ 上游：全部 mock，零真实费用

## 一、最终形态（与任务书有偏离，均已实测论证）

**HTTPS + 用户自有域名 + 非标准端口 9500 + DNS-01 真实证书**：

- 入口：`https://app.anxinban.art:9500`
- 实例：`https://i-<随机>.i.anxinban.art:9500`（D2 随机子域）
- 证书：Let's Encrypt 通配（`*.i.anxinban.art` + `app.anxinban.art` + apex），
  acme.sh DNS-01 / DNSPod API 签发，**浏览器无警告**（co-signaling 实测）

偏离任务书的三处及原因：

1. **弃用 nip.io**——协调者决策 A：改用用户域名 anxinban.art。
   nip.io 实测同样被 EdgeOne 拦截（见下），并非可用退路。
2. **从 HTTP 改成 HTTPS**——任务书假设「非标准端口通常不受影响」，
   实测证伪：腾讯云 EdgeOne 对「指向大陆未备案 IP 的域名 + HTTP GET」
   在**所有** 9500 段端口传输层拦截（302 → webblock），与端口无关；
   `/etc/hosts` 绕过无效（拦截看传输中 Host 头）。POST 带 body 穿透、
   裸 IP 不受影响，但浏览器形态均不可用。**HTTPS（哪怕自签）完全不被拦**。
   最终用 DNS-01 签了真证书，连证书警告都没有。
3. **LiteLLM 虚拟密钥 tpm/rpm 放宽**（100k/20 → 5M/500），mock 链
   token 记账失真，见「产品发现」第 1 条。

## 二、验证结果（全部实测，无推断）

### 公网形态全链路（2025-12-04 12:20 前后，真实公网、真实 DNS、真实证书）

| 步骤 | 结果 | 证据 |
|---|---|---|
| DNS 解析（app + 泛解析随机子域） | ✅ | `dig` 返回 211.159.186.39 |
| 证书信任链 | ✅ | issuer `C=US, O=Let's Encrypt`；curl 无 `-k` 直连 200 |
| 入口登录页（公网 GET） | ✅ 200 | curl 无 resolve 无 -k |
| 未知实例子域 | ✅ 303 跳登录 | 符合设计 |
| 注册（邀请码表单） | ✅ | 浏览器（headless Chrome） |
| 登录 | ✅ | 浏览器，跳转 `/` |
| 实例创建（ensure） | ✅ ready | host `i-0118943815.i.anxinban.art` |
| 代理访问实例工作台 | ✅ | 浏览器加载完整 dsh 界面（17 工具） |
| 研学对话（mock 模型） | ✅ | 发「你好」→ 页面渲染 `mock-ok`，用量 4 tok |
| 生图（mock） | ✅（实例内链） | smoke.sh 网关链断言 + 实例内直连 200 |

### smoke.sh（云上，13/13 PASS，HTTPS 终态复跑）

```
PASS  spawner /healthz
PASS  网关链：key签发→文本(mock)→生图(mock)→吊销
PASS  研学后端物料目录（materials=25）
PASS  两用户注册→登录→实例创建
PASS  user1 经子域代理访问本人实例（HTTP 200）
PASS  user2 经子域代理访问本人实例（HTTP 200）
PASS  user1 访问 user2 实例被拒（403）
PASS  user2 访问 user1 实例被拒（403）
PASS  未登录访问实例被拒/跳转（HTTP 303）
PASS  实例1→实例2 网络层不可达（nftables）
PASS  实例→公网不可达（internal tenant-net）
PASS  实例→网关前端可达
PASS  实例内 bwrap 存活（Path B seccomp 生效）
```

### 实例加固（R3 Path B 终证，云上复验）

- runsc + 自定义 seccomp（`/etc/yx/seccomp-bwrap.json`，Docker v25.0.13
  默认 profile + 命名空间 syscall 放行插到 index 0）
- bwrap 在实例内存活（smoke 断言）
- `--read-only` + tmpfs /tmp + cap-drop ALL + no-new-privileges + 768MB + pids 256

### 内存预算（红线 ≤3GB）

栈合计约 **1.4GB**（litellm 1.08GB 是大头，spawner ~102MB，study ~81MB，
caddy ~20MB，pg×2+redis+mock 合计 ~150MB）；实例每个 175-200MB，
768MB 上限内。宿主 15GB 总内存、可用 ~6.5GB，10 实例满配 +2GB 后仍有余量。

## 三、产品发现（真实 bug / 设计缺口，按严重度）

1. **LiteLLM `/v1/messages` 流式路径 TPM 预扣失真**（重要）：
   虚拟密钥默认 tpm_limit=100k 时，研学对话单轮（大 system+17 工具 schema，
   请求体 ~85KB）在「Remaining ≈ 满额」的情况下持续 429——预扣按
   max_tokens+输入估算远超实际（mock usage 仅 4 token），UI 陷入
   「请求太频繁」重试死循环。**生产接真实模型前必须实测标定 tpm/rpm**，
   内测已在 compose 放宽到 5M/500 并注释原因。
2. **密钥吊销不幂等导致用户永久无法删除**（重要，已修）：
   LiteLLM `/key/delete` 对不存在的密钥返回 400/404，经 gateway-front
   统一映射为 invalid_request；`deleteUserData` 把吊销失败当硬错误，
   任何历史残留（如运维手动清钥）都会永久卡死删除。修复：
   `revokeUserKey` 幂等化（missing key 视为成功），见
   `services/spawner/src/gateway/client.ts`。
3. **spawner 页面 CSP `default-src 'none'` 禁止一切 fetch**（设计事实）：
   服务端渲染页无 JS 是有意设计，但意味着「登录后自动进入/创建工作台」
   目前没有任何 UI 入口——浏览器端无法用 API。用户只能直接访问实例 URL。
   **待产品决策**：要么首页加入口（需要放宽 connect-src），要么实例 URL
   通过其他渠道（管理台/邮件/展示）下发。10 人内测可人工发送 URL。
4. **docker create 不分配 IP/端口**（已修）：`endpointMode` 两种模式
   create 阶段都无地址，云上 Docker 29 实测。修复为占位 endpoint +
   start 后 re-inspect（`resolveStartedEndpoint`）。
5. **Docker CLI 客户端侧读 seccomp**：`--security-opt seccomp=<path>`
   由客户端解析，spawner 容器必须挂 `/etc/yx`（compose 已挂载）。
6. **runsc 无内嵌 DNS**（R3 已知，云上确认）：实例用静态 IP 访问
   172.32.40.10/11。

## 四、EdgeOne 拦截实测矩阵（README 有完整表格）

| 形态 | 结果 |
|---|---|
| 域名+HTTP GET，9500/9501/9520/9599 | 全灭（302 webblock） |
| /etc/hosts 绕过 | 无效（拦截在传输层） |
| POST 带 body | 穿透但浏览器不可用 |
| 裸 IP HTTP | 200 |
| 域名+HTTPS（自签/真证书、任意子域 SNI） | 200，不拦 |
| nip.io | 与自有域名同等被拦 |

**含义**：备案前内测必须全站 HTTPS；SNI 明文可见但当前未触发拦截是
观察事实不是承诺。生产正式形态仍是 ICP 备案。

## 五、遗留事项（如实清单）

1. ~~冒烟测试用户清理~~ **已完成**（2025-12-04 收尾）：吊销幂等修复
   随新镜像部署后，20 个测试用户经 admin API 正式删除路径全部清除
   （销毁实例→删卷→吊销密钥→删用户+审计），孤儿 tenant 卷手动复核后
   移除。最终态：仅保留产品 owner's admin 账号（wuliang）+ 1 个预热
   实例，零测试用户/零孤儿卷/零孤儿虚拟密钥。实操备忘：smokealpha
   临时提 admin → 重置密码哈希 → admin API 逐删 → 降回 user → 自助
   删除（/account/delete 禁止删 admin，设计如此）。
2. **证书续期 cron**：README 给了 cron 行，未实际安装（建议运营确认后装）。
3. **实例 URL 分发**：无 UI 入口（产品发现 3），内测靠人工。
4. **SNI 拦截风险**：观察性事实，备案前无法根除。
5. **cleanup-smoke.mjs**：脚本本身已修好（issuer 装配错误），但
   out-of-process 删用户有结构性限制（进程内密钥缓存/状态机），
   README 已标注正确姿势；考虑未来加 spawner 侧 admin CLI。
6. **staging 证书闹剧**：`./issue-cert.sh --staging` 实测签出了生产证书
   （acme.sh `--server letsencrypt` 覆盖 `--staging`）——因祸得福，
   但脚本参数语义不准确，已在使用时注意；如需严格 staging 去掉 --server。
7. **smoke.sh 自污染**：每次全量跑会创建 2 个 smk 用户+实例。本次已
   清理；日常维护按 README 三.3 的清理路径处理。

## 六、交付物清单

- `deploy/cloud/`：docker-compose.yml、deploy.sh、invite.sh、smoke.sh、
  teardown.sh、issue-cert.sh、cleanup-smoke.mjs、README.md、caddy/Caddyfile
- `deploy/security/seccomp-bwrap.json`（Path B）
- `services/spawner/`：Dockerfile、docker-runtime create endpoint 修复、
  seccompProfile 支持、gateway client 吊销幂等修复
- `study-mock/server/Dockerfile` + entrypoint
- `docs/deploy/mock-openai-upstream.py`：`/v1/responses` 端点
  （LiteLLM anthropic→responses 翻译链）
- 本文档
