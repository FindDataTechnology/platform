# agent-on-demand-residency

状态: 已生效（由 change `ability-hosting` 落盘；对应蓝图 `product-blueprints/ability-layer.yaml` story `us-ability-on-demand-residency`，ADR-0041）

范围: 部署单元（宿主机 / 能力单元）在云端「什么时候真的跑」，以及"不是常驻"这件事怎么被判定、
被记账、被验收。本文只规定**可判定的行为**，不规定调度器实现。

---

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

### Requirement: 唤醒执行器只在该起的时候起、到点真停

系统 SHALL 提供唤醒执行器（`ability-wake-executor/1`，`lib/ability-wake-executor.js`）：槽位 MUST 仅在调用到达时创建；同一会话 MUST 复用同一槽（不重复冷启，唤醒不改会话身份）；idle 到点 MUST 真停止承载进程（不是"仍在跑但标闲置"）；支持挂起的 runner MAY 进 warm 池，超 `warmHoldSeconds` MUST 销毁。容量到顶 MUST 明确拒绝（`ability_wake_capacity_exhausted`，HTTP 429），MUST NOT 无限排队；启动失败 MUST 返回 `ability_wake_failed`（503）且不留半死槽；未配置执行器 MUST 返回 `ability_wake_unavailable`（503），MUST NOT 假装能起。

#### Scenario: 没调用就没有进程
- **WHEN** 无任何会话调用云端能力
- **THEN** 承载进程数为 0（用 `process.kill(pid,0)` 探活判定，不得只看状态字段）

#### Scenario: idle 到点真停
- **WHEN** 会话在 `idleReleaseSeconds` 内无调用
- **THEN** `sweep` 真调 runner.stop，进程消失；再次调用是新进程（warm 被禁用时如实冷启）

#### Scenario: 门不过不起进程
- **WHEN** 调用方未登录、令牌不含该工具或授权已收回
- **THEN** 返回 403，且唤醒执行器零调用（先过访问门，再起进程）

### Requirement: 访问门的拒绝原因必须可区分

云端能力访问的裁决 MUST 对下列情形给出不同错误码，不得合并成同一个：未登录 `ability_login_required`、设备被撤销 `ability_device_revoked`、令牌无效/过期/越权 `ability_token_invalid` / `ability_token_expired` / `ability_token_scope_mismatch`、授权缺失或被收回 `ability_grant_missing`、工具未被授权 `ability_tool_not_granted`、软配额 `ability_quota_soft_limited`。收回一条授权后，下一次裁决 MUST 立刻报 `ability_grant_missing`，不得等到令牌自然过期。

#### Scenario: 被收回与非授权可区分
- **WHEN** 运维收回某主体对某能力的授权后客户端继续用旧令牌调用
- **THEN** 裁决返回 `ability_grant_missing`（不是 `ability_token_scope_mismatch`），运维能直接判"是被收回"

### Requirement: 时间语义统一以毫秒表达

所有跨进程/跨网络的时间量（令牌 `exp`、设备挑战 `expiresAt`、授权 `expiresAt`、采样 `at`）SHALL 以毫秒 Unix 时间表达，入参以秒表达的有效期（`ttlSec`）MUST 在写成时间戳前乘以 1000。`ttlSec` SHALL 被夹在 `[1, 3600]`（短期是硬性语义，不签发长期令牌）。

#### Scenario: 六十秒就是六十秒
- **WHEN** 以 `ttlSec: 60` 签发令牌后真实等待 2 秒再校验
- **THEN** 校验通过；等待 61 秒后报 `ability_token_expired`

#### Scenario: 挑战跨网络不误过期
- **WHEN** 设备拿到 120 秒的挑战，网络往返耗时 300 毫秒后签名回传
- **THEN** 服务端验签通过（挑战按 120 秒计，不是 120 毫秒）
