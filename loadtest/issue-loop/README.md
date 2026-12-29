# issue-loop 回归循环（可重复测试环）

针对 2026-12-11 两份测试报告（feature-test 与 stress7）暴露问题的修复验证环。
**完全本地**：实例镜像 + 真实研学后端（backend/study）+ 场景化 mock 模型/生图，
不连任何真实模型、真实生图、生产环境，不产生费用，不需要登录账号。

## 覆盖的问题 ↔ 场景映射

| 报告问题 | 修复 | 验证场景 |
|---|---|---|
| 超宽条幅/手环出不了 50:7、10:1（feature-test 1） | 生成宽底图 + 服务端内容感知裁切（crop-to-ratio） | `s2-banner`：端到端生图→裁切→登记，后端实测比例 ≈7.14 |
| 手册 JSON 末尾缺括号、连败 9 次（stress7 W1） | 服务端 json-repair 容错修复 | `s3-manual`：故意截断的 manual 载荷一次生成成功，无重试风暴 |
| 失败卡直出网关机器码（feature-test T2） | patch-tool-output 人话渲染 | `s5-failtest`：注入 502 网关错误，正文无 [YX:] / request_id / PI_AI_ERROR |
| 策划工作台不跟随项目切换（问题 2）+ 重复项目无提示（4/6） | study:workspace-changed 事件 + 重复横幅 | `s1-project-switch`：切换器换项目，事件派发且后端当前项目跟随；重复项目横幅与区分信息在 |
| 素材 url 404（T5）+ projectId 过滤失效（T6） | 代理前缀重写 + 后端过滤 | `s4-assets-filter`（API 级）：过滤真生效、无效 id 400、url 经 /study/files 可取 |
| 会话加载失败→输入框锁死（stress7 W2） | patch-session-reopen 有界退避自动重试 | `s6-session-reopen`：WS 断连注入后输入框自愈、消息真实送达 |
| 画布状态矛盾/比例误报（7）、登记误拒（5）、文档结构校验连打回（S5/17）、T1 公文重复写（16） | 见 `docs/deploy/issue-loop-plan-20261211.md` | 单元测试层锁定（plugins/*/tests），本环单元门关 |

## 一轮怎么跑

```sh
# 首次或镜像有改动时构建（arm64）：
docker buildx build --platform linux/arm64 \
  -f deploy/images/harness/Dockerfile -t yx-harness:issueloop-20261211 --load .

bash loadtest/issue-loop/run-round.sh        # 第 1 轮
bash loadtest/issue-loop/run-round.sh 2      # 第 2 轮
```

一轮做的事：
1. 单元/补丁测试（harness 补丁 + study-material-design/manual/trip-workflow/execution-canvas + backend/study assets）；
2. `down -v` 清卷重来，起 instance + study-backend + mock-llm；
3. 顺序跑 6 个场景（s2 在 s4 前——T5 的 url 验证依赖已登记素材）；
4. 汇总 `out/round-N/round-report.json`，全绿退出码 0，否则 1。

判过标准：单元全绿 **且** 6 个场景全 ok。任一不满足即本轮失败。

## 失败 → 修复 → 下一轮

1. 看 `out/round-N/<scenario>.json` 的 checks 与 `<scenario>.log`，截图 `<scenario>.png`；
   mock 决策在 `docker compose -p yx-issue-loop -f loadtest/issue-loop/docker-compose.issue-loop.yml logs mock-llm`；
2. 修复后：插件/补丁改动必须重烘镜像（上面的 buildx 命令）再跑下一轮；
   只改驱动或 mock 时直接跑下一轮即可（mock 是 bind-mount，instance 重启后生效）；
3. 排查期 `KEEP=1 bash loadtest/issue-loop/run-round.sh N` 保留现场；
4. 不要为了转绿放宽断言——断言即验收标准，放宽等于没修。

## 已修复的驱动器 bug（相对 stress7 驱动）

- 审批点击计数跨步骤累计 → `approveGates` 每次返回当次点击数，按步骤归零；
- 输入框假死被误判为步骤完成 → `sendMessage` 必须验证「文本离开输入框且进入会话」，
  未验证通过即判失败（browser.mjs）。

## 诚实声明（覆盖边界）

- **W2 应用层 error 分支**：浏览器测的是连接级断连恢复（上游 resync 路径）；
  patch 修复的「history 应用层失败 → error 无重试」分支由
  `deploy/images/harness/patch-session-reopen.test.mjs` 在真实压缩产物上锁定
  （退避序列/代次作废/状态守卫/幂等），两者合起来覆盖「一次失败永久死亡」。
- **mock 模型不是真模型**：场景脚本驱动的是确定性工具序列，验证的是产品链路
  （裁切、修复、渲染、过滤、跟随），不验证真实模型的推理与遣词。
  真实模型下的表现仍以云端人工/半自动测试为准。
- **策划工作台视觉跟随**：S1 验证的是跟随机制（事件 + 后端状态切换），
  标签页内容的视觉刷新未做像素级断言。
- 实例重启后 launch-token 轮换导致的 WS 鉴权失败是上游设计（生产由平台会话桥掩盖），
  本地无平台层，不在本环模拟。
