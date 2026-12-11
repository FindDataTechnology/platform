# Design

## Context

见 `proposal.md`。三个当前事实决定实现形状：

- `paas/packages/facet-kernel` 0.0.1 只有四个路由模块、零运行时依赖、import 无副作用；`src/harness.js` 的注释把 scheduling 明确判给宿主。
- 壹座已有成熟的宿主内实现：`paas/task-engine.js`（任务记录、串行队列、重启修复、会话压力）+ `paas/cron.js`（cron/one-shot/IANA 时区、错过补跑、暂停恢复），状态词是 `queued / running / done / failed / interrupted`。
- 根规格已有可复用的契约：`agent-run-ledger` 的八态闭集、`work-claim-lease` 的工作台键、`worker-leasing` 的租约、`host-capability-placement` 的 unknown≠present、`task-contract` 的信封、`unified-call-ledger` 的账字段。

## Goals / Non-Goals

**Goals:**

- 让 work 路由成为第五路由，且在没有壹座、没有 AI harness 的机器上，排期与 tool 任务能真实执行。
- 引擎保持纯状态机（`tick(now)` 可注入），使 import 无副作用、可重放、可独立测试。
- 任务状态收敛到一份闭集，宿主既有状态词只做映射。
- 迁移期同一调度空间只有一个时钟。

**Non-Goals:**

- 不搬 `task-flow` 看板与流程 UI（留壹座，读面）。
- 不做多机调度器（萬星的多机编排属收费面）。
- 不把 dsh 会话/温区/驻留逻辑搬进内核（宿主执行器负责）。
- 不迁抓取 GitOps 全链；CronJob 仍可作为触发源。
- 不做用户根跨云同步；只做本地单写。

## Decisions

### D1 第五路由，而不是把调度塞进 harness 路由

**选择**：`src/work.js` 独立成路由，导出任务/节奏引擎与执行器契约。

**理由**：调度必须在零 harness 时成立（tool-only 机器）。若塞进 harness 路由，work 能力会随 harness 路由一起被省略或替换，违反「单条路由可替换/省略而不破坏其余」。**备选**：扩展 harness 路由——被否，因为工具执行不需要 adapter 契约。

### D2 引擎纯状态机，时钟由驱动器注入

**选择**：`tick(now)` 只推进状态；独立驱动器 `facet-kernel up` 用 OS 级定时器调用它，宿主嵌入时用自己的调度循环调用它，但两者都不在引擎内起 `setInterval`。

**理由**：保住 import 无副作用、同一输入可复算；避免嵌入场景出现第二个时钟。**备选**：内核自带定时器——被否（副作用 + 双触发 + 难重放）。

```text
   driver (OS timer / host loop)
        |  tick(now)
        v
   work engine (pure) --lease--> executor --evidence--> settle
        |                                              |
        +---------------- store (user root) <----------+
```

### D3 任务状态用 `agent-run-ledger` 八态做唯一闭集

**选择**：内核只认 `pending / leased / working / produced / committed / predicate_failed / abandoned / not_executed`；壹座 `queued/running/done/failed/interrupted` 作为读面映射（`queued→pending`、`running→working`、`done→committed`、`failed→predicate_failed`、`interrupted→abandoned`）。

**理由**：闭集已有规格与地址语义；两套词并存会让「同一任务两个状态」成为永久债务。**备选**：保留宿主状态词并把内核映射过去——被否，等于权威仍在宿主。

### D4 存储用内置 `node:sqlite`，留接口可换

**选择**：`src/work-store.js` 定义窄接口（任务、租约、tick 租约、证据、结算），默认实现用 `node:sqlite`（Node ≥22.5 内置），保持零运行时依赖；无 `node:sqlite` 的环境回退 JSONL 追加账。

**理由**：单机并发与崩溃恢复需要事务；外置驱动会破坏零依赖承诺。**备选**：JSONL 唯一实现——可行但租约 CAS 与扫描成本高；外置 sqlite 包——被否（依赖）。

### D5 单时钟用 tick 租约（CAS），不用文件锁

**选择**：store 中一行 `tick_lease(space, holder, expires_at)`，以单条 UPDATE ... WHERE 过期 条件抢锁；抢不到即以结构化错误返回当前持有者。跨机共享 store 时同一租约天然生效。

**理由**：文件锁只在单机有效，且网络盘不可靠；租约与任务租约同一模型，可由第三方复算。**备选**：宿主协调器指定唯一 ticker——被否（又把调度判给宿主）。

### D6 节奏方言收窄到三种可移植形式，并 fail closed

**选择**：节奏声明只接受 `cron`（5 字段、显式 IANA `tz`）、一次性绝对时刻、`every` 间隔（1–200 × minute/hour/day/week，带锚点）；可选 `maxRuns` 与错窗策略（默认 `skip`，显式 `catchUpOnce` 时给容差）。6 字段、秒级、宏（`@daily`）一律结构化拒绝并给出合法形状。相对延迟一次性由宿主在接受时先解析成绝对时刻，再声明给内核。

**理由**：内核零依赖，需自带最小解析器；`every 40 days` 这类规则不能被 cron 近似（壹座已有此语义，必须保住）；错窗策略收成显式参数，避免"补跑"成为不可见的宿主行为。**备选**：只收 cron + when——被否（会丢间隔语义）；宿主预计算 `next_at`——被否（裸机无法声明节奏）。迁移前用存量 `jobs.json` 的表达式与上限做兼容性对拍，被拒的逐条列出并转写。

### D7 分派是纯函数，输入是挂牌快照

**选择**：`dispatch(card.requires, listingsSnapshot, allowed_harnesses)` → 候选集，排序按（核证分数降序，id 升序），无随机；`unknown` 不计入 `present`。

**理由**：第三方可重放同一候选集，满足 `task-contract` 的可复算要求。**备选**：按负载均衡动态选——被否（不可复算）。

### D8 执行器两类，结算在引擎侧

**选择**：执行器只做执行并交回证据草稿；验收与状态推进由引擎按 `acceptance` 求值。tool 执行器走能力路由的工具面；harness 执行器走 harness 路由的 adapter。

**理由**：执行者不得自验收（`turn-acceptance-authority`）。**备选**：执行器自行判定完成——被否。

### D9 账是一本，内核可注入

**选择**：work 路由定义 `ledger.append(row)` 窄接口，行字段即 `unified-call-ledger` 的字段；内核默认写本地账，宿主可注入自己的账（壹座/萬星）且不产生第二本。

**理由**：裸机要有账，托管面不能多一本。**备选**：内核不记账——被否，裸机无法结算成本。

## Risks / Trade-offs

- [迁移期双触发] → tick 租约 + 每 cell 切换清单：先停旧引擎、再导入、再开内核驱动器；探针按「同一 slot 只一行触发记录」判红。
- [状态词映射丢失语义] → 映射表进代码常量并对存量 `jobs.json` 全量跑一遍，列出无法映射的记录，不静默归并。
- [`node:sqlite` 实验性] → store 接口隔离；CI 里跑两条实现（sqlite 与 JSONL）同一套契约测试。
- [cron 兼容缺口] → 上线前用存量表达式清单对拍；被拒表达式逐条转写并归档，不做静默兜底。
- [时区/DST] → 存 UTC 时刻 + 显式 IANA tz；用跨 DST 的用例验证「每天 09:00」不漂移。
- [内核变重变成运行时] → 引擎与驱动器分文件；self-check 断言 import 后无计时器；包体预算设上限。
- [用户根被云盘同步] → 明确非目标：SQLite 文件不做文件级同步；跨机只同步声明与已结算账，活跃租约不复制。
- [宿主行为回退] → 壹座切换按 cell 灰度，保留旧引擎快照与回滚开关；回滚只允许「停内核驱动器 + 恢复 jobs.json」一条路径。

## Migration Plan

1. 内核侧先落地：work 路由、store、tick 租约、执行器契约、驱动器；`self-check` 增加「五路由 + 无计时器」断言。
2. 壹座单 cell 试点：冻结旧 cron 写入 → 导入 `jobs.json`（稳定 id，保留 `sourceTag`）→ 内核驱动器接管 tick → `runTurn` 变成 harness 执行器 → 对账一周触发记录。
3. 萬星：`fleet-reconcile` 把 cadence 写成内核节奏声明，「一岗一条」的去重判据保留，删掉第二条任务记录的物化路径。
4. 抓取线：CronJob 保留为触发源，但触发后创建/推进的是 work 路由任务，语义不再自定。
5. 全量后把旧 `cron.js` 的调度职责标记退役；`task-engine.js` 保留执行器与会话职责，不再拥有任务状态词。
