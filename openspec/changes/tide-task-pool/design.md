# Design: 任务池 × 槽位解耦

## D1 三层模型

**Card（卡）**是工作事实的最小单位，状态机不变（queued/ready/offered/running/
blocked/done）。**Task（任务）**是一次 agent 会话的执行单位，从卡池按批化规则
聚合而来，携带一组卡。**Slot（槽位）**纯执行容量。

```
card_pool:     {card → 可派?}          （现有 ledger 的投影，零新状态）
task_queue:    [task1, task2, ...]      （新表 tasks + task_cards 关联）
slot_runner:   N 个并发位，取任务→起会话→任务结束→归还
```

## D2 批化规则与 lane 概念归 facet 配置面（用户 2026-12-14 定调）

> 用户原话：「批化规则之类的应该是可以控制的，这个机制应该是属于 facet，最好是
> 做成可配置的。lane 的概念其实应该在 facet 层面控制的」。

**归属**：批化规则与 lane/槽位策略都是**编排配置**，归 facet 配置面（与 role-prefs
同构）；tide 的池构建器只消费，不持有。

**先例即契约**（role-prefs，2026-12-13 已上产）：
- 配置文件：`~/.facet/pool-policy.json`（与 `~/.facet/harness.json` 同级同位）
- 读面：看板 GET `/api/tide/pool-policy`（facet 侧模块 `facet/pool-policy.js`，
  校验+持久化，与 role-prefs.js 同构）
- 写面：PUT 单键更新，校验在 facet（非法规则在保存时拒收，不在池构建时爆炸）
- 消费：tide 池构建器每轮热读该文件（与 runner 热读 harness.json 同法）；
  缺文件 = 内置默认（ships-dark，与 FD_PROXY_FORWARDER 同哲学）

**默认规则表**（可整体被配置覆盖）：

| 角色族 | 每任务卡数 | 聚合键 | 例 |
|---|---|---|---|
| implement | 1–3 | 同 change + needs 相邻 | 2.1→2.2 串一段做 |
| review | 1–5 | 同角色，可跨 change | 5 张 review 一批 |
| verify | 1–5 | 同角色，可跨 change | 同上 |
| CI 修复 | ≤10 | 同 workflow/同红面 | 10 张 fix-ci 批 |
| steward/merge | 1 | 独立 | |

**lane 概念归 facet**：槽位数量（slots）、并发上限、per-harness 路由优先级——
这些今天就散在 launcher.sh env 和 harness.json 两处；本 change 把它们收进
pool-policy.json 的 `slots` 段，launcher 退化为纯执行壳（只做 ulimit/环境钉，
不再裁决数量）。看板由此可以「主动调控」：改配置即生效（热读），与
promote/pause 等运行期调控互补。

**约束**：tide 代码里 MUST NOT 再有批化数字的硬编码（1–3/1–5/10 只出现在
默认配置里）；facet 的校验器 MUST 拒绝会造成死锁的规则（如 implement 批上限
与 needs 链串行性冲突的配置——校验在写入时，不在运行期）。

## D3 槽位取任务：事件驱动，不再按 change 拍轮询

- 槽空闲事件（任务结束/启动失败回收）→ 取队首可启动任务 → 启动。
- 队列重排事件：新任务入池 / 主动调控（promote/pause/pin）。
- **不再存在**「drive 每 15s 扫 change 起 lane」的派发拍——drive 只负责「池同步」
  （扫 ready/blocked 变化 → 生成/作废任务）与「专业轮」（steward/rework/
  first-dispatch）入池。

## D4 主动调控面

CLI：`tide pool list|promote|pause|pin|reprioritize|drain`；看板同源 API。
调控只改队列序位与可启动性，不动卡的状态机。

## D5 迁移（分两步，每步可独立上线）

1. **影子期**：任务池与旧 drive 并行双跑（池只读、只打印「如果按池派会怎样」），
   对照 24h，等池的决策面与旧派发等价或更优（判据：每槽任务真可派率 100% vs 旧
   架构实测 <60%）。
2. **切换**：launcher 的 drive 拍退化为池同步；槽 runner 接管启动。旧路径保留
   feature flag 一个版本。

## D6 与 guard/skip 家族的关系

「卡能不能进池」由现有判据决定（guard/skip_ci_pending/ciWait/needs/whitelist），
本 change 只消费池的**可派投影**；任务内每张卡仍走完整 gate，任务只是把
「1 卡 1 会话」升级为「N 卡 1 会话」并让槽位永远喂满。

## D7 不做

- 不做跨角色任务（一个任务里既 implement 又 review）——角色语义是 gate 的基础。
- 不做持久化任务的中间状态恢复（会话崩溃 → 任务重入队，卡重走 gate，够用）。
- 不动 gate 判据与 needs 谓词。
