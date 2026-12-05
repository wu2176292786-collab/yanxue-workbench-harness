# 实例抓取改走内网代理：修复与实测（2026-12-05）

- 测试用户：临时账号（测试后已通过自助删除清掉容器、卷与密钥）
- 实例：`inst_10045d0be2a536f2`，tenant-net `172.32.40.5`
- 镜像：`yx-harness:proxyfix-20261205`
- 真实 Agent：实例内 `dsh --profile headless`，模型 `MiniMax-M3.1-Flash`
  （网关虚拟密钥，走真实上游）。**没有**传旧的 `/data/dsh-home/web-headless.yml`
  覆盖层，避免它把 web 配置盖住、掩盖真实 profile 层的问题。

## 1. 根因（修复前）

实例内 `dsh study-lite --dump-config` 的有效配置是：

```
- id: web
  config:
    searchProvider: deepseek-search-api
    fetchProvider: http          # ← 错误：应为本内网代理的 deepseek-fetch-api
```

容器内 `profiles/study-lite/cordis.patch.yml` 有 **662 行、三份完整文件**
（第 1/232/454 行各有一个模板首行 `# Your patch layer ...`）：

1. 当前镜像默认值（`fetchProvider: deepseek-fetch-api`）；
2. 旧镜像默认值的整份副本（`fetchProvider: http`）；
3. 第 2 份的再次整份副本。

`entrypoint.mjs` 的 `restoreUserPatch()` 每次启动都把「上次的整个文件」原样
接到新 profile 后面；文件本身又是「镜像默认 + 上次追加」，于是每重启一次
整份复制一次。补丁按「同 id 后者覆盖」，旧副本里的 `fetchProvider: http`
排在新默认值之后，把代理配置压了回去。`web-fetch-http` 又是可用的匿名直连
provider，于是 Agent 的 `yx_web_fetch` 静默走了直连，实例零外网/零 DNS，
报 `EAI_AGAIN`。

`!!js` 不是原因：修复后同一份文件里的 `!!js` 表达式正常求值，代理返回 200
（见下面 baike 审计）。

## 2. 修法

1. **用户层显式标记**（`deploy/images/harness/user-layer.mjs`）：启动时只保留
   标记之后的用户层，镜像默认值不再被反复追加。历史文件没有标记时：
   - 以当前镜像默认值开头且后面没有模板首行 → 视为真正的用户层；
   - 后面又出现整份旧文件 → `legacy-duplicated`，丢弃；
   - 无法归属 → `legacy-unknown`，丢弃。
   丢弃前备份到 `$DSH_HOME/profile-legacy-backups/`，并写启动日志。
2. **直连路径物理移除**（`deploy/profiles/study-lite/cordis.patch.yml`）：
   `web-fetch-http` 置 `disabled: true`。抓取只可能走 `web-deepseek-api`
   （内网代理）；provider 不可用时工具显式报错，不会静默直连。
3. 代理侧 `engine: auto` 的浏览器降级逻辑不变。

单元测试：`node --test deploy/images/harness/user-layer.test.mjs` → 9/9。

## 3. 三种抓取实测（2026-12-05 07:49–07:50 UTC）

Agent 指令均为「只调用一次 `yx_web_fetch`，不要搜索」。

| 目标 | Agent 回答要点 | 代理审计（来源 `172.32.40.5`） |
|---|---|---|
| `https://baike.baidu.com/item/故宫` | HTTP 200，正文开头「第一批全国重点文物保护单位、世界文化遗产、中国明清两代的皇家宫殿…」 | `engine=deepseek, bytes=83564, status=200` |
| `https://todomvc.com/examples/react/dist/`（JS 渲染页） | HTTP 200，正文出现 `Double-click to edit a todo` | `engine=browser, fallback=true, bytes=657, title=TodoMVC: React` |
| `http://mp.weixin.qq.com/s?__biz=…`（公众号文章） | HTTP 200，但正文只有「环境异常 / 当前环境异常，完成验证后即可继续访问。/ 去验证」 | `engine=browser, fallback=true, bytes=82, finalUrl=…/mp/wappoc_appmsgcaptcha?…` |

原始审计行见 `audit.jsonl`。

公众号那条是**上游反爬**：微信对无登录态/无 cookie 的抓取返回验证页，
HTTP 仍是 200。代理与浏览器降级都正常，不是本次 bug。

## 4. 安全回归（同一实例内）

```
direct-https-baike ERROR EAI_AGAIN
direct-ip-1.1.1.1  ERROR ENETUNREACH
metadata           ERROR ENETUNREACH
web-proxy-health   HTTP 200
```

实例仍无外网、无 DNS、无法访问元数据；只能到内网代理。

强制把 `fetchProvider` 改回 `http`（`--patch force-http.yml`）再跑 Agent：

```
Error: configured web provider "http" is not registered
```

即：直连 provider 已物理不存在，配置错误会显式报错，不会静默回落直连。

## 5. 历史损坏文件的自愈（同一实例）

把修复前那份 662 行的损坏文件写回 profile，重启容器：

- 重启后 profile 变为 **239 行、1 个模板首行**；
- 启动日志：
  `[entrypoint] 检测到旧版整份复制的 profile patch（legacy-unknown），已丢弃并备份到 /data/dsh-home/profile-legacy-backups/cordis.patch.yml.2026-12-05T07-52-35-852Z.bak`
- `dsh study-lite --dump-config`：`fetchProvider: deepseek-fetch-api`，
  `web-fetch-http: disabled: true`。

再验证用户层保留：在标记后追加 `ui-theme preference: dark`，重启后仍在
（245 行、1 个标记），`--dump-config` 生效，且 web 配置不受影响。

## 6. 遗留与建议

- **已运行的旧容器不会自动换镜像**：两个存量实例仍是
  `yx-harness:search2-20261205`。它们在闲置 30 分钟后被停掉，下次访问会用
  新镜像重建容器（数据卷保留），届时入口脚本会自动清掉损坏的 profile。
  要立即生效可在管理台「实例监控 → 强制回收」后让用户重新访问。
- 微信「环境异常」验证页：属于上游反爬，不应在实例侧硬绕。建议产品上
  把它识别为「需要验证的页面」并引导用户提供正文或改用其它来源；不做
  验证码绕过。
