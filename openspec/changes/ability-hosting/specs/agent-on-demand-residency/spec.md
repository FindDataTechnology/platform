# agent-on-demand-residency (delta)

## ADDED Requirements

### Requirement: 驻留档位是三档而非二元

部署单元 SHALL 声明 `residency`，取 `resident` / `on-demand` / `scheduled`，缺省 SHALL 为 `resident`（与 ADR-0010 的现状一致）。`on-demand` MUST NOT 被实现为「常驻 + 事后杀」；它 SHALL 以会话面接入：呼叫时 `admit`（命中 warm 槽或冷建）、`bind` 后跑回合、回合结束 `release`/`unbind` 回池。

#### Scenario: 缺省仍是常驻
- **WHEN** 部署单元未声明 `residency`
- **THEN** 行为与引入本档位之前逐字节一致（常驻、不被 idle 回收）

#### Scenario: 按需档不常驻
- **WHEN** 一个 `on-demand` 单元在两次呼叫之间空闲
- **THEN** 宿主不保留该会话的进程（槽位可被他人认领），且在下一呼叫时能恢复同一 `sessionId`

### Requirement: 会话身份与状态跨唤醒不变

`on-demand` 单元在一次 `park → resume` 或 `release → admit` 之后 SHALL 保持同一 `sessionId` 与同一工作区；允许更换 slot 或 Pod，MUST NOT 重置会话、MUST NOT 丢弃工作区状态。冷建时 SHALL 从 append-only 会话日志与工作区重建，重建失败 MUST 显式失败（不得开一个空白会话冒充恢复）。

#### Scenario: 换 Pod 不换身份
- **WHEN** 一个会话被释放后在新 Pod 上重新接入
- **THEN** `sessionId` 不变，后续回合可见此前上下文

#### Scenario: 重建失败不冒充
- **WHEN** 会话日志哈希链校验失败
- **THEN** 唤醒以结构化错误失败，不开空白会话

### Requirement: 唤醒有延迟预算并被测量

`on-demand` 单元 SHALL 声明 `wakeBudget: {p50, p95}`（可按 harness 分别声明）。每次唤醒 SHALL 记录分段耗时 `profile` / `spawn` / `handshake` / `mcp_ready` / `first_signal`，并写入结构化日志与观测面；超过预算 SHALL 标记为超预算事件，MUST NOT 静默通过。无法测量的分段 SHALL 记为 `null` 并保留其余分段，MUST NOT 丢弃整条记录。

#### Scenario: 超预算可见
- **WHEN** 一次唤醒的 `first_signal` 超过声明 p95
- **THEN** 该次唤醒标记为超预算并出现在观测面，附各分段实测值

#### Scenario: 分段缺失不静默
- **WHEN** spawn 失败导致后续分段不可测
- **THEN** 记录中 `spawn` 为失败、其它分段为 `null`，整条唤醒记录仍存在

### Requirement: 唤醒幂等且防风暴

同一 `sessionId` 的并发呼叫 SHALL 只允许一次 `admit`；其余调用 MUST 复用同一入口或排队，MUST NOT 并发创建第二个沙箱（既有 `ALREADY_ACTIVE` 语义）。租户配额耗尽 SHALL 显式拒绝并给出可解释原因（`concurrent-limit` / `cluster-capacity`），MUST NOT 排队至超时。

#### Scenario: 并发同会话只起一份
- **WHEN** 同一会话在 1 秒内收到 5 个呼叫
- **THEN** 只创建一个沙箱/一次 bind，其余复用同一入口，`ALREADY_ACTIVE` 只出现在真正冲突的路径

#### Scenario: 配额到顶明确拒绝
- **WHEN** 租户并发已达上限且新呼叫到达
- **THEN** 立即返回 `concurrent-limit`，不排队到超时

### Requirement: 预热按节奏而非全量

`scheduled` 单元 SHALL 按其工作节奏在窗口前预热；`on-demand` 单元 MAY 在收到首个意图信号（例如呼叫前的探测/预热请求）时预热，MUST NOT 对所有已部署单元周期性全量预热（那等于常驻）。预热失败 MUST 静默计数，MUST NOT 影响用户动作。

#### Scenario: 节奏前预热
- **WHEN** 一个 `scheduled` 单元的窗口即将开始
- **THEN** 其在窗口开始前已 warm，首个回合不承担完整冷建

#### Scenario: 不全量预热
- **WHEN** 平台上存在大量长期无呼叫的 `on-demand` 单元
- **THEN** 它们不占用热槽，也不被周期性预热

### Requirement: 成本可见并与档位对齐

系统 SHALL 输出每单元的驻留成本归因：常驻时长、唤醒次数、warm 命中/冷建次数、单次唤醒耗时分布；计量口径 MUST 与档位解耦（换档只改单价与配额，不改口径）。

#### Scenario: 命中率可算
- **WHEN** 查询某 `on-demand` 单元近 7 天账
- **THEN** 可读出唤醒次数、warm 命中次数、冷建次数与其比值，供报价前实测
