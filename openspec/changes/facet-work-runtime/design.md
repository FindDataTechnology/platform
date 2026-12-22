# Design: facet-work-runtime

## 背景与定位

FACET 的 work route 已经把「任务是什么、什么时候触发、怎样结算」做成纯状态机（`packages/facet-kernel/src/work.js`），并且 spec 明确要求 `createHarnessExecutor` 是 host-injectable。问题出在 **host 产品面缺位**：

- 现有 `packages/facet-kernel/bin/facet-kernel.mjs` 只是低层 driver，默认只接 `tool` executor，且 `createHarnessExecutor` 直接 `adapter.start(); adapter.turn(prompt); adapter.stop()`，与 `AcpHarnessAdapter.turn(sessionId, text, options)` 以及 `createSession` 的会话生命周期不一致。
- 用户入口 `facet` CLI 没有 `work` 命令；`facet task` 目前读 Tide 台账（`facet/cli/task-commands.mjs`），不能代表 FACET 自己的任务。
- 引擎的 `executeDue` 在 `working` 状态里等待执行器返回；若 host 进程崩溃，任务会停在 `working`，后续 tick 因 `state === "working"` 被过滤而永久不再触发。

本 change 把「kernel 契约 → host 执行面」这段补齐：**内核保持纯状态机与 host-agnostic，host 负责 ACP 会话构造与定时器，CLI 负责声明和管理**。不新建第二套 scheduler，也不让 kernel 依赖 Tide / 豆包客户端 / 特定 harness。

## 组件与数据流

```
facet work declare <card.json>
        │  (validateRunCard, cadence, store.putTask)
        ▼
 ~/.facet/work/  (createWorkStore: sqlite 优先, 读不到 node:sqlite 回落 jsonl)
        │
facet work tick --once / up  (host 唯一 timer)
        │ engine.tick(now)
        ▼
createWorkEngine:
   acquireLease(kind:"tick", key:space, holder, ttl=60s)
   recoverStaleWorking(now)       ← 新增
   for due tasks:
     acquireLease(kind:"task", key=workbench|task.id, ttl=taskTtlMs)
     executor.execute(task)
        │  createSessionHarnessExecutor (新增)
        ▼
openWorkHarnessSession(task):
   resolveAcpAgent({cwd, harness})  ← FACET_WORK_ACP_SPEC / 本机 ACP catalog / FACET_ACP_BIN
   createHarnessRegistry({adapters:{acp: AcpHarnessAdapter}})
   createSession({key:"acp", spawnSpec, provider, sessionId})
        │
        ▼
session.turn(prompt, { taskId })
        │  ACP stdio agent (doubao acp serve / claude-code-acp / codex / fake fixture)
        ▼
{ text, stopReason, usage } → evidence
        │
        ▼
settleWithEvidence → evaluateEvidence → committed | predicate_failed
   + ledger / run / evidence / settlement 记录
```

## 关键决策

### D1：会话执行器放在 kernel，但通过 `openSession` 注入 host 能力

- `createSessionHarnessExecutor({ openSession, name = "harness", capabilities = [] })` 不 import 任何 ACP 模块；`openSession(task)` 由 host 提供，返回 `session`（必须有 `turn`/`stop`）或 `{ session, harness }`。
- 执行语义：
  - `prompt = task.card.input.prompt`（必填，已由 `validateRunCard` 保证）；
  - `session.turn(prompt, { taskId: task.id })`；
  - 返回值归一：`success = stopReason !== "cancelled" && stopReason !== "error" && !res.error`（未知 stopReason 不判成功? 实际上 ACP `end_turn` 正常；遵循「unknown 绝不算 pass」：成功只认 `end_turn` / 无 stopReason 且有 text 的兼容假会话? 采用 `stopReason === "end_turn" || stopReason === undefined || stopReason === null` 且 `!error`；`cancelled`/`error`/其他非 `end_turn` 记失败）；
  - `output` 取 `result.text`，`facts.harness`、`evidence.stopReason`、`usage` 透传；
  - `finally` 中调用 `session.stop()`，stop 失败不覆盖判词。
- 这是对现有 `createHarnessExecutor` 的补充而非破坏（保留旧导出，避免已用的自检/契约测试红）。若统一实现更简洁，可让旧函数转调新函数但保持其导出与行为。

### D2：过期 `working` 恢复必须由内核做，不能靠 host 自觉

- `executeDue` 在进入 `working` 前把 `task.leaseExpiresAt = lease.lease.expiresAt` 写入 store（现有代码已有该字段，只是 `finally` 删除内存对象字段；崩溃时磁盘保留）。
- `tick(now)` 在 tick lease 内、处理到期任务前，扫描 `space` 内 `state === "working"` 且 `leaseExpiresAt` 存在且 `<= now` 的任务：
  - 以 `deferred.executor` / `deferred.executorKind`（缺省 `harness`/`harness`）构造失败证据 `{success:false, output:"", facts:{}, error:"worker_lost: lease expired"}`；
  - 调用 `settleWithEvidence`，`windowStart = deferred.windowStart ?? task.nextAt`、`startedAt = Date.parse(deferred.startedAt) || now`；
  - 周期任务自动 `nextAt = nextOccurrence(...)`，一次性任务落 `predicate_failed`；记 `run`/`ledger`/`evidence` 记录，`stateReason = "predicate_failed"`（或失败原因，不伪 committed）。
- 缺 `leaseExpiresAt` 的遗留 `working` 任务不自动恢复（避免误杀正在启动的执行器）；只有具备到期租约的行才恢复。`taskTtlMs` 默认 300_000；host 可调大以容纳长任务，但这不改变「过期可接管」语义。

### D3：`facet work` CLI 复用 kernel 存储，不另建账本

- root 解析：`--root` > `FACET_ROOT` > `~/.facet`；work store 目录 `<root>/work`；与 `packages/facet-kernel/bin/facet-kernel.mjs` 一致，同一台机器只有一个 work 账本。
- space 解析：`--space` > `FACET_WORK_SPACE` > `local`；持有者：`--holder` > `work-cli:<pid>`。
- `facet work` 的 `declare` 接受 `--card <path|inline-json>`；`list/show/ledger` 输出 JSON（`--json` 可显式，默认人类可读或 JSON 单行? 统一输出 JSON 行对调用方友好；人类摘要可读）。`ledger` 支持 `--task <id>` 过滤；`show` 包含 `nextRun`。
- 所有命令都创建 engine 后执行一次并 `store.close()`；不缓存全局状态。
- `run-now` 同步执行 `engine.runNow(id)` 并输出结算结果；`tick --once` 同步执行 `engine.tick(now)`；`up` 用 `setInterval`（或 `setTimeout` 自调度）按 `--interval-ms` 触发，单进程内用 `running` 标志防堆叠，SIGTERM/SIGINT 清理 timer 并输出 stopped 事件。
- 错误契约：未知子命令/缺参数 exit 2；引擎结构化错误带 `code`，非零退出并输出 `{ok:false, error:{code,message}}` 到 stderr/stdout（调用方可解析）。

### D4：ACP 会话接线复用 `facet.cli` 已有实现，不复制协议

- 在 `facet/cli/facet.js` 中导出 `openAcpSession`（已有函数）和 `claudeAcpCredential`（已有函数），不重写 ACP adapter。
- `facet/cli/work-commands.mjs`（或拆出的 `work-harness-session.mjs`）构造 `openWorkHarnessSession(task)`：
  - `cwd`：`task.card.input.cwd` 优先，其次 `--cwd`/`process.cwd()`；必须为绝对路径（ACP 要求）。
  - `harness`：`task.card.input.harness` > CLI `--harness` > `harness-config` 的 `default`/首个可用 catalog harness；默认对用户本机 catalog 选 `doubao`（若可用）或 `claude`。
  - 测试/自定义覆盖：`FACET_WORK_ACP_SPEC` 是 `{command,args,cwd?,env?}` JSON；存在时直接使用，不读 credential；次选 `FACET_ACP_BIN`（若存在）；再走 `server/acp-local-harnesses.js` 的 `localAcpSpawnSpec(harness,{cwd,model})`；找不到时返回 `null` 让 executor 报 `no_executor` 或结构化错误，绝不伪造会话。
  - credential：对 `claude`/`acp` 用 `claudeAcpCredential()`，缺失回退 `resolveProvider`；对 doubao/codex 等自带登录的 agent 用与 `chatRun` 相同的 neutral credential（`{baseUrl:"agent",apiKey:"agent",model:"",env:{}}`），避免 `ANTHROPIC_*` 泄漏。
  - 通过 `createHarnessRegistry` + `AcpHarnessAdapter` + `createSession` 构造会话；会话 id 用 `facet-work-${task.id}-${Date.now}` 每次新建，不复用 chat 的 `.facet-chat-session.json`。
- 测试夹具：`scripts/lib/dsh-contracts/fake-acp-agent.mjs --mode=normal`（UTF-8 stdio，reply 默认 `fake acp ok`），通过 `FACET_WORK_ACP_SPEC` 注入；断言 ledger 输出包含 `fake acp ok`、`run.state === "committed"`。

### D5：不引入 PG / daemon 安装 / Tide 迁移（留给后续 change）

- 本 change 的存储复用 kernel 的 sqlite/jsonl，足以验证本地执行面；PG backend 属于 `facet-work-pg-store` 变更（用户已定同机单 PostgreSQL 实例，按 role+database+schema 隔离）。
- launchd 安装、多机 lease、配额/并发限制属于下一层 `facet-work-service`；Tide 巡检迁入与删除 Tide launcher/slot-worker 属于 `tide-uses-facet-work`，避免一个 change 同时改执行层和领域层。
- 本 change 不触碰 `facet/cli/task-commands.mjs`（Tide 台账命令），避免与 `facet work` 混淆；后续可在 `facet tide task` 下统一。

## Benchmark 对照与取舍

- **Temporal / Inngest**：优势是持久化工作流 + 可观测重试；FACET 已具备「纯状态机 + 可注入时钟 + 租约 + 账本」，本 change 补的是本地 CLI/执行器接入，做到「单机零依赖、可断网、可复算」，而不是引入外部服务。代价：本 change 不做自动重试阶梯与分布式 worker 池，后续按需加。
- **GitHub Actions runner**：任务声明 + 日志 + 调度是同一产品面；FACET 复用 Run Card，卡片 `input` 直接携带 prompt/cwd，不新增 YAML workflow 语法，保持与 work route 的往返契约。
- **Hermes / 壹座**：只作为 ACP 后端（harness），不拥有调度权；因此 `facet work` 不 import 它们，只 spawn `AcpHarnessAdapter` 的 stdio 子进程。
- **更简单方案：只包一层 `facet-kernel up` + 环境变量**——不选。理由：缺 `facet work` 命令族（用户要创建/管理定时任务）、缺真实 ACP 会话接线、缺过期恢复；这些正是「任务执行机制」的核心，不能靠 shell 包装假装完成。

## Anti-goals（做错即判失败）

- 不得在 kernel 内引入 `setInterval`/`setTimeout` 或读取 `Date.now()` 默认时钟；`tick(now)` 保持显式注入。
- 不得另建第二套任务状态/账本（例如自己写 `~/.facet/work/tasks.json` 绕过 `createWorkStore`，或用 Tide 台账存 FACET 任务）。
- 不得把 `unknown` 判成 `committed`；`stopReason:"cancelled"`、执行器异常、过期租约都必须是失败结算。
- 不得直接修改共享主树 `/Users/chengsishi/finddata/paas-tide`；所有实现只在 Tide 派发的隔离 worktree 内。
- 不得依赖豆包客户端或 Tide 的 launcher/slot-worker 才能跑 `facet work`。

## 回滚 / 迁移路径

- 纯新增 CLI 与 kernel 导出；回滚只需 revert 本 change 的提交（`facet work` 命令消失，旧 `facet-kernel` 与 `facet task` 行为不变）。
- 数据兼容：复用既有 `~/.facet/work` 的 sqlite/jsonl schema，不新增必填任务字段；`createSessionHarnessExecutor` 为新导出，`createHarnessExecutor` 保留原签名，旧自检/测试不应变红。
- 后续迁移：`tide-uses-facet-work` 先以 shadow/对照方式把巡检 task 声明为 FACET work card，验证 `facet work` 调度与 Tide 原有巡检结果一致后再删 Tide 自建路径；任何一步失败可停用新 card 回到旧路径。

## 风险

- **ACP 会话启动慢/凭据缺失**：`openSession` 失败应返回结构化失败证据，不能挂死；`createSession` 是惰性的但首次 `turn` 才握手，所以失败发生在 `run-now`/`tick` 内，结算为 `predicate_failed`。
- **tick 租约 TTL 与长任务**：默认 `tickTtlMs=60_000`、`taskTtlMs=300_000`；长于 5 分钟的回合需要调大 `taskTtlMs` 或后续做租约续期；本 change 先在测试里用短 TTL 验证过期恢复，生产参数由 host 环境变量覆盖。
- **双 driver**：`facet work up` 与 `facet-kernel up` 同 root/space 共享 tick lease，第二个会得到 `BUSY` 或跳过；它们不会各自跑一份任务。实现必须在输出中显式保留 `BUSY` 信息。