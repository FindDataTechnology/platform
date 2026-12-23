# facet-work-runtime Specification

## Purpose
**用户定位（2026-12-23）**：循环任务不应跑在豆包客户端，也不应继续由 Tide 自建 launcher / slot-worker / 限额等基础设施承担。FACET 必须有「创建、调度、暂停、恢复、重跑、查账」的任务执行机制；Tide 只保留领域编排（blueprint/change/card/gate/admit/wave/steward/worktree/evidence），执行统一调用 FACET。 **已有底座，但缺产品面**：packages/facet-kernel/src/work.

## Requirements

### Requirement: `facet work` 提供完整本地任务管理命令族

`facet` CLI SHALL 提供 `facet work <subcommand>`：`declare`、`list`、`show`、`ledger`、`pause`、`resume`、`run-now`、`cancel`、`tick`、`up`。所有命令 MUST 经 `@finddatatethechnology/facet-kernel` 的 `createWorkEngine` 与 `createWorkStore` 读写同一份 work 账本（默认 `~/.facet/work`，可由 `FACET_ROOT`/`--root` 覆盖；默认空间 `local`，可由 `FACET_WORK_SPACE`/`--space` 覆盖），MUST NOT 另建第二套任务存储。每个命令 MUST 在一次进程内完成并退出（`up` 除外），退出后状态可由另一进程读回。

#### Scenario: 声明后跨进程可查

- **WHEN** 进程 A 执行 `facet work declare --card card.json`（卡片 id=`demo`），进程 B 执行 `facet work list --json` 与 `facet work show demo`
- **THEN** 进程 B 的列表包含 `demo`，show 返回同一卡片与 `nextAt`；两次调用使用同一 `FACET_ROOT` 时结果稳定

#### Scenario: 暂停不触发、恢复从未来窗口继续

- **WHEN** 对周期任务执行 `facet work pause demo`，跨过若干到期窗口后执行 `facet work resume demo`
- **THEN** 暂停期间 `facet work tick --once` 不执行该任务；恢复后 `nextAt` 指向恢复时刻之后的未来窗口，不补跑暂停期窗口

#### Scenario: 取消进入 abandoned

- **WHEN** 对 pending 任务执行 `facet work cancel demo`
- **THEN** `show` 返回 `state="abandoned"`、`nextAt=null`；后续 tick 不再触发

#### Scenario: run-now 走同一证据结算

- **WHEN** 对周期任务执行 `facet work run-now demo` 且执行器成功
- **THEN** 任务完成本次执行并落 `committed`，`nextAt` 仍是原 cadence 的下一未来窗口（run-now 不改变周期）；`ledger` 可查到本次行

### Requirement: ACP harness 执行器经会话运行时真实执行

`facet work` SHALL 注册 `kind="harness"` 执行器，并通过 `createSession` + `AcpHarnessAdapter` 驱动外部 ACP stdio agent。执行器 MUST 从任务卡片读取 `input.prompt` 与 `input.cwd`（缺省 `process.cwd()`，须为绝对路径），调用 `session.turn(prompt, { taskId })`，读取返回 `text`/`stopReason`/`usage` 作为证据，并在结束时调用 `session.stop()`。成功只认 `stopReason` 为 `end_turn` 或无错误（不认 `cancelled`/`error`）；`unknown` MUST NOT 当作 `committed`。未找到可用 ACP agent 时 MUST 以 `not_executed/no_executor`（或结构化宿主错误）诚实记录，MUST NOT 伪造成功。

#### Scenario: 真实 ACP 子进程完成一条任务（正例）

- **WHEN** 设置 `FACET_WORK_ACP_SPEC` 指向 `scripts/lib/dsh-contracts/fake-acp-agent.mjs --mode=normal`，声明 `requires.kinds=["harness"]`、acceptance=`command-succeeds` 的任务并执行 `facet work run-now`
- **THEN** 任务结算为 `committed`；`facet work ledger --task <id>` 中存在 `executor` 为 harness、`outcome="pass"` 的记录，证据 output 包含 `fake acp ok`；`show` 的 `lastRunState="committed"`

#### Scenario: 无 harness 诚实降级

- **WHEN** 临时 root 下没有任何 ACP agent 可用（无 `FACET_WORK_ACP_SPEC`、无 `FACET_ACP_BIN`、catalog 不可用），声明 harness 任务并 `tick --once`
- **THEN** 任务进入 `not_executed` 且 `stateReason="no_executor"`；不产生 `committed` ledger 行

#### Scenario: 回合被取消或执行器异常不判成功（负向对照）

- **WHEN** 夹具/注入会话返回 `stopReason="cancelled"`，或 `openSession` 抛错
- **THEN** 任务结算为 `predicate_failed`，`lastRunState="predicate_failed"`；不得出现 `committed`

### Requirement: 常驻 driver 与单时钟互斥

`facet work up` SHALL 以单个进程内定时器周期性调用 `engine.tick(Date.now())`（默认 30000ms，可由 `--interval-ms`/`FACET_WORK_TICK_MS` 配置），并防止同一进程内重叠执行；`facet work tick --once` SHALL 供外部调用单次 tick。二者 MUST 遵守 work route 的 tick CAS lease：同 root/space 的并发 tick 只有一个能执行，另一个 MUST 返回 `BUSY`（或 skips），MUST NOT 在同一窗口重复执行同一任务。`up` 收到 `SIGTERM`/`SIGINT` 时 MUST 清理定时器并退出。

#### Scenario: 双驱动只有一个拿到 tick lease

- **WHEN** 两个 engine 以相同 store/space 并发调用 `tick(now)`（或两个 `facet work up` 同时启动）
- **THEN** 一个返回 `ok:true`，另一个返回 `ok:false, code:"BUSY"`；同一任务在同一窗口只产生一条 `run` 记录

#### Scenario: up 可被 SIGTERM 停止

- **WHEN** 启动 `facet work up --interval-ms 100` 后发送 `SIGTERM`
- **THEN** 进程退出码 0（或干净退出），stdout 有 `stopped` 事件，不残留子进程/定时器

### Requirement: 测试与配置不依赖真实外部账号

ACP harness 解析 SHALL 支持 `FACET_WORK_ACP_SPEC`（JSON `{command,args,cwd?,env?}`）作为显式覆盖，供测试或自定义 ACP agent 使用；未设置时按本机 `server/acp-local-harnesses.js` catalog / `FACET_ACP_BIN` 解析。凭证 MUST 复用 `facet chat` 的既有解析（Claude 用 `claudeAcpCredential`，自带登录的 harness 用中性 credential），MUST NOT 在日志或账本中写入 API key。

#### Scenario: 测试通过显式 ACP spec 离线跑通

- **WHEN** 测试设置 `FACET_WORK_ACP_SPEC` 为 `{"command": process.execPath, "args": ["scripts/lib/dsh-contracts/fake-acp-agent.mjs"]}` 并执行 CLI
- **THEN** 不需要网络或真实账号即可得到 `committed` 与 `fake acp ok` 输出，且 ledger 中不含任何 `sk-`/`Bearer` 形态密钥

#### Scenario: 显式 harness 选择生效

- **WHEN** 卡片 `input.harness="fake"` 或 CLI `--harness` 指定 harness，且本机 catalog/`FACET_WORK_ACP_SPEC` 可解析
- **THEN** spawn 的 agent 命令/参数来自该选择；未知 harness 不静默回落到其他 harness，而是诚实失败（`no_executor` 或结构化错误）
