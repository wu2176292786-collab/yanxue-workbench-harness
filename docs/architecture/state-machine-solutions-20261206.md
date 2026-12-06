# 隐式状态机治理方案（2026-12-06）

上游文档：隐式状态机 inventory（聊天交付，待并入本文档）。本文只讲怎么修。

原则：**钱的状态必须显式、持久、单源；防线状态必须扛重启；推导状态必须有兜底。**

---

## P-A 双预留状态机合并（image-quota Redis Lua × credit_reservations Postgres）

### 现状

| | image-quota（#6） | credit budget（#2） |
|---|---|---|
| 存储 | Redis Lua（内存，appendonly=no） | Postgres 事务 |
| 语义 | 每日生图**张数**配额 + 预留/提交/释放 | 调用**金额**预留/结算/释放 |
| 一致性 | 进程崩溃后 reserved 泄漏靠未知机制 | TTL+清扫闭环 ✅ |

两台机器都管"预留→结算"，互不知晓——一次生图要在两个系统里都占额，**跨系统无原子性**：
先占Redis后占PG（或反过来），第二步失败时第一步的占用靠运气回收。

### 方案：单一事实源分层（推荐）

```
金额    → 唯一权威：Postgres credit_reservations（已有，闭环完整）
          fail-closed，精确
张数    → 不再维护独立预留机！改为派生态：
          当日已用 = credit_ledger 当日生图流水 + active 生图预留数
          预留动作复用 credit budget 的 reserve（金额即单张价格）
```

- Redis Lua 状态机**整体退役**。张数检查变成一次 PG 查询（有索引，微秒级），
  在 litellm pre-call hook 里与 reserve 同事务或紧邻执行。
- 一致性收益：一次生图只有一次预留（钱和张数同源同生死），
  崩溃恢复语义只剩一套（TTL+expire）。
- ingest 60 秒滞后不影响正确性：active 预留补上了在途部分。
- 迁移路径：① hook 里张数检查改走 PG（影子运行，与 Redis 结果对账一天）
  ② 无差异后切断 Redis 写 ③ 退役 Lua。Redis 本身保留（响应缓存还在用）。

**工作量**：中。主要在 gateway hook + gateway-front 配额检查点改造+对账。
**风险**：低——影子对账期可灰度，随时切回。

### 备选（不推荐）

保留两台机器+定死占用顺序（先钱后张数）——跨系统原子性本质上无解，
只是把泄漏窗口收窄，迟早还要还这笔债。

---

## P-B guard 熔断器持久化+可观测（#4）

### 现状

`WeakMap<agent对象, State>`——重启归零、跨会话归零、外部完全不可观测。
其中**付费幂等登记表（paid Map）跨会话归零是安全漏洞**：
同一 operationId 换个会话就能重复执行付费操作，与设计意图直接冲突。

### 方案：实例卷持久化 + 分层状态

```
存储    /data 是实例持久卷（profile 持久化已实证），写
        /data/guard-state.json，每次状态迁移即落盘（原子写：tmp+rename）
分层    ├─ session 级：calls/failures/repeats/breaker（熔断本就是任务级）
        └─ instance 级：paid 幂等登记表（跨会话共享，TTL 24h 过期）
键      agent 对象需审计其运行时形状——若带 session/conversation id 用之；
        没有则实例内单槽位（工作台实际使用=单活会话为主），
        审计结论写进实现报告，不虚构
启动    插件加载时 rehydrate；breaker 已触发者启动即恢复熔断
```

### 可观测性（顺手解决）

```
1. 熔断触发时向执行画布事件流发合成事件 run.interrupted
   （fold.ts 已有 task.resumed/interrupted 词汇表，同体系扩展）
   ——同时解决了 P-D 的一部分！
2. breaker 原因进 blocked 文案已有；补一个 /__yx/guard 只读端点
   供前端展示"熔断保护中"状态（可选，二期）
```

**工作量**：小-中。核心难点只有一个：agent 对象形状的实证审计。
**红线**：落盘不能暴露用户敏感参数——paid 表只存 operationId 哈希+时间戳。

---

## P-C web-proxy 验证墙冷却持久化（#5）

### 现状

`walledUrls`/`wallStrikes` 双内存 Map，进程重启=冷却全解冻=Agent 重新撞墙。

### 方案：Redis TTL 键（语义天然契合）

```
已核实：web-proxy 与 redis 同在 egress-net ✅，零网络改造

walled:<urlHash>      SET NX EX 600      ——冷却期即 TTL，到期自动消失
wallstrikes:<client>  INCR + EXPIRE 窗口  ——计数器带窗口 TTL

重启语义：web-proxy 重启 → Redis 还在 → 冷却继续生效 ✅
Redis 重启（罕见） → 冷却清零 → 退化到现状，fail-open 可接受
```

代码改动量极小（两个 Map 的 get/set 换成 redis 调用，逻辑不变）。
注意复用 db 1（db 0 是生图配额——P-A 退役后 db 0 也空了）。

**工作量**：小。**风险**：极低，可灰度（先双写对比一天）。

---

## P-D 事件流推导态卡 running 兜底（#8）

### 现状

turn 状态纯从 SSE 事件折叠推导；事件流断（崩溃/断网/插件崩）→ 永远 running → 前端永远转圈。

### 方案：双保险

```
保险1（治本） P-B 落地后熔断必发 run.interrupted 合成事件——
             最大的中断源有了显式事件
保险2（兜底） fold 推导加超时规则：
             running 且最近事件距今 > guard 任务超时（15min）+ 余量
             → 推导为 interrupted(timeout)，UI 标注"连接中断"
             纯推导层修改，零写入成本，永不误伤（真活着的任务有心跳事件）
```

**工作量**：小。**依赖**：保险1依赖 P-B，保险2独立可先行。

---

## P-E 时间戳即状态（#10/#11）——不改造，只立碑

sessions `revoked_at/expires_at`、key 轮换的行存在性——语义本身没毛病，
是成熟的软删除模式。**不改代码**，在 schema 注释里把状态解读规则写明
（哪几个字段组合出什么状态），防止后人误读。工作量：微乎其微。

---

## 实施路线建议

| 波次 | 内容 | 理由 |
|---|---|---|
| 第一波 | P-C（Redis冷却）+ P-D保险2（fold超时兜底） | 最小改动直接消除两个已知痛点 |
| 第二波 | P-B（guard持久化+熔断事件）+ P-D保险1 | 防线完整化，两份工作天然耦合 |
| 第三波 | P-A（双预留合并，影子对账→切换→退役） | 最大最重，前两波稳定后再动钱 |
| 顺手 | P-E 注释立碑 | 任何一波捎带 |

每波独立可部署、独立可回滚。P-A 的对账期是硬要求——钱的事情不赌。
