# agent-residency Specification

## Purpose

The resident lifecycle domain for deployed Agent Services: agents stay resident with cross-day continuous context, act autonomously only through platform-injected self-turns driven by a declared work rhythm, overflow into a warm zone under host memory budgets, and pause reversibly (ADR-0010).

## Requirements

### Requirement: Resident agents are not idle-reaped

A deployed Agent Service's runtime child SHALL remain resident by default: the runner SHALL NOT reap it after any idle interval, and its next message SHALL be served without a cold start. Idle reaping survives only as the warm-zone demotion mechanism under the host memory budget (below); it is never a timer on its own.

#### Scenario: An idle resident stays warm

- **WHEN** a resident child has been idle longer than any configured interval and a message arrives
- **THEN** the message is served by the warm child with no cold start

### Requirement: The warm zone demotes under budget and re-warms in seconds

The runner SHALL enforce a per-host memory budget for resident children (a configurable cost per agent, calibrated from the measured resident footprint, against a configurable host budget). When the budget would be exceeded, the runner SHALL demote the idle-most resident child into the warm zone — the process is reaped while its state stays on disk — and the demotion SHALL be visible in health. In pod mode (add-dsh-pod-adapter) the accounting unit is the pod: a resident pod counts its sampled RSS once against the budget (falling back to the configurable per-pod cost floor), never once per member; demoting a pod demotes every member to warm together, and any member's next touch re-warms the pod with all members composed from disk state. A warm child (or pod) SHALL re-warm on its next touch in seconds, with its context intact; demotion SHALL NEVER discard state or lose sessions. Promotion back to resident happens on touch, and the runner SHALL hysteresis against thrash (no automatic promote/demote cycles under a boundary-hovering load).

#### Scenario: Over-budget demotes the idle-most resident

- **WHEN** starting or keeping a resident child would exceed the host memory budget
- **THEN** the idle-most resident child is demoted to the warm zone, its state remains on disk, and health reports it as warm

#### Scenario: A warm child re-warms with context intact

- **WHEN** a message arrives for a warm-zone child
- **THEN** it re-warms within seconds and answers with its prior context intact — no cold, stateless restart

#### Scenario: No thrash at the boundary

- **WHEN** load hovers at the budget boundary
- **THEN** the runner does not repeatedly demote and re-promote the same child

#### Scenario: A pod counts once and demotes whole

- **WHEN** a pod hosting three members is the idle-most resident at a budget breach
- **THEN** the budget charged the pod's RSS (or per-pod floor) once — not three agent costs — the pod's process is demoted with all three members reporting warm, and any member's next message re-warms the pod serving all members

### Requirement: Context rolls daily with a carry-over digest

For each resident agent the runner SHALL roll the active session at a configured day boundary: the outgoing session is archived, a fresh session opens, and a 「昨日纪要」 digest of the outgoing session is injected at the head of the new session. The digest SHALL be produced by a platform-injected self-turn of the agent itself at rollover (metered like any turn). Daily digests and session archives SHALL be pushed to a configurable archive target; the loss window on host death SHALL be at most one day.

#### Scenario: Day rollover carries the digest

- **WHEN** an agent's active session crosses the configured day boundary
- **THEN** the outgoing session is archived, the new session opens with the digest of the previous day injected at its head

#### Scenario: Archives land on the configured target

- **WHEN** a rollover completes
- **THEN** the digest and the session archive are pushed to the configured archive target, and a host failure loses at most the current day

### Requirement: The effective rhythm schedules self-turns

Each agent has an effective work rhythm — the deployment descriptor's override when present, else the manifest's declared default; no rhythm means the agent only answers and never acts on its own. The runner's scheduler SHALL fire self-turns at the rhythm's due times: every self-turn is a platform-injected turn queued through the same bounded queue as messages, observable as a turn whose initiator is the agent itself, and carrying token metering. A missed due time (runner restart, pause, warm zone) SHALL be skipped, never caught up in a burst.

#### Scenario: A due rhythm fires a self-turn

- **WHEN** the effective rhythm's due time arrives for a resident agent
- **THEN** a self-turn is enqueued through the shared queue and its execution is observable and metered

#### Scenario: No rhythm means no self-turns

- **WHEN** an agent has no effective rhythm
- **THEN** the scheduler never injects any turn for it

#### Scenario: The deployer override wins

- **WHEN** the descriptor carries a rhythm override differing from the manifest default
- **THEN** the override is effective and the manifest default is ignored

#### Scenario: Missed dues are skipped

- **WHEN** a due time passes while the agent is paused or in the warm zone
- **THEN** that occurrence is skipped and no catch-up burst runs on resume

### Requirement: Pause is reversible and explicit to callers

Pausing an agent SHALL demote it to the warm zone, stop all injections (self-turns and message serving), mark its registry entry paused, and bring its consumption to zero. A caller reaching a paused agent SHALL receive an explicit paused error, never a timeout or a cold start. Resuming SHALL restore serving with context intact in one action. The platform's emergency stop SHALL be the same mechanism triggered by the platform rather than the deployer.

#### Scenario: Paused callers get an explicit error

- **WHEN** an A2A call arrives for a paused agent
- **THEN** the caller receives an explicit paused response, not a timeout

#### Scenario: Resume restores serving

- **WHEN** a paused agent is resumed
- **THEN** it re-warms on the next event with context intact and its rhythm resumes from the next due time

#### Scenario: The emergency stop reuses pause

- **WHEN** the platform triggers the emergency stop on an agent
- **THEN** the agent enters the same paused state a deployer pause produces, and the same resume path applies

### Requirement: 唤醒足迹的有效期

驻留准入所用的「归档足迹」SHALL 是一条**带测量时间的证据**，SHALL NOT 无期限生效。
每次归档 SHALL 同时记录字节数与测量时刻；判定唤醒投影时，测量时刻早于 `CELL_FOOTPRINT_TTL_MS`
（默认 6 小时，值 ≤ 0 关闭过期）的足迹 SHALL 被视为不存在，该次唤醒 SHALL 按默认足迹判定
（与「该 cell 从未被测量过」同一路径），并在下一次挂起时重新测量。

带足迹字节数但**没有测量时刻**的记录 SHALL 同样按过期处理（其年龄不可知）。

门限本身（内存余量 floor、默认足迹字节数、驱逐链、并发唤醒预定）SHALL 不因本要求改变。

#### Scenario: 过期足迹不再锁死唤醒

- **WHEN** 某 cell 的归档足迹已超过 TTL，且按该足迹投影会低于内存余量门槛
- **THEN** 该足迹不参与判定，唤醒按默认足迹判定并得以成行，下一次挂起时重写新的足迹

#### Scenario: 新鲜足迹仍按全额判定

- **WHEN** 归档足迹在 TTL 之内
- **THEN** 它照旧全额计入投影；不足时唤醒仍被拒，驱逐链与并发预定行为不变

#### Scenario: 拒绝证据区分离由

- **WHEN** 一次唤醒因归档足迹被拒
- **THEN** 拒绝记录 SHALL 携带「默认足迹是否本可过闸」的标志，使运营面能区分「陈旧证据挡住」与「真的内存不足」

### Requirement: 孤儿 home 先量化、可回收必须过保留期

runner 材料化的每个 agent home（`<homeRoot>/<childKey>`，ACP 为 `<homeRoot>/ws/<agentKey>`）在 agent 离开服务集后 SHALL 被周期性地列量（孤儿 home 事实：key/字节/年龄）并经事件通道记录，使不可见占用可查。回收 SHALL 默认关闭（`orphanHomeRetainDays = 0` 仅测量）；开启时 SHALL 仅回收满足以下全部条件的 home：超过保留期、其 key 既不在重新列举的服务集也不在保留白名单、且删除前二次确认服务集未变。回收 MUST 记日志与审计事件，MUST NOT 静默删除。保留期内的 home 与服务集内（含 warm zone）的 home MUST NOT 被回收。

#### Scenario: 只测量不删除（默认）

- **WHEN** `orphanHomeRetainDays` 为 0 且存在已离开服务集的 home
- **THEN** 该 home 的字节与年龄经 `orphan_home` 事件可查，磁盘内容不变

#### Scenario: 超龄孤儿被回收并留审计

- **WHEN** `orphanHomeRetainDays > 0`，一个 home 的年龄超过保留期且其 agent 不在服务集
- **THEN** 该目录被删除，并产生 `orphan_home_reclaimed` 审计事件（含 key/字节/时刻）

#### Scenario: 服务集内的 home 不被回收

- **WHEN** 回收时该 agent 重新回到服务集（含 warm zone）
- **THEN** 对应 home 保留，不产生回收事件
