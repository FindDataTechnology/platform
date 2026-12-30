# FACET Fleet CLI：跨机器 Goal Loop 自部署（facet-fleet/1）

> 归属：FACET 单一协同内核（Goal Loop / Work 账本 / 租约 / 交付与验证闸门）。
> Tide 是核心编码方案（BDD、Git 交付、CI 验证预设）；万星（Constellation）复用同一内核与 `fleet-controller` 接口，不另建调度状态机。
> 状态：首版（2026-12-29），覆盖控制面循环与 worker 节点常驻，已有单元测试与真实 PG 冒烟。

## 1. 它替代了什么

跨机 Goal Loop 最早用一组每机脚本搭起来：Mac 上的 `goal-driver.sh` + launchd、Windows 上的 `work-node.cmd` + 计划任务、以及手写环境变量。功能可用，但新客户无法直接部署。

`facet fleet` 把这些收进 FACET CLI，只需一份 `facet-fleet/1` JSON 配置：

| 旧的每机脚手架 | FACET 原生替代 |
|---|---|
| `goal-driver.sh`（15s 轮询 active goals → `goal drive`） | `facet fleet up` |
| `work-node.cmd`（拼 `FACET_WORK_*` → `facet work up`） | `facet fleet node up` |
| 手工检查配置/PG/路径 | `facet fleet doctor` |
| 查 goals / work 状态 / 节点心跳 | `facet fleet status` |
| 手写配置 | `facet fleet init` |

`fleet up` 只负责“何时对哪个 active goal 调一次现有 `goal drive`”；轮次状态机、work 租约、候选选择、Git 合并、验证闸门都仍在 `lib/goal-loop-*.js` 与 `packages/facet-kernel/src/work*.js` 中，没有第二套实现。

## 2. 快速开始（新客户）

要求：Node 22+、可访问的 PostgreSQL（或被已有部署复用的 PG）、每台 worker 配好 ACP harness（例如 doubao-cdp / marvis-cdp）。

```bash
# 1) 生成配置模板（默认 ~/.facet/fleet.json，或 FACET_ROOT/fleet.json）
facet fleet init --file ./fleet.json

# 2) 按注释/字段说明填写 controller 与 node 段（见 §3）

# 3) 校验配置、路径与 PG 连通性（不健康退出码 1）
facet fleet doctor --config ./fleet.json --role all

# 4) 查看 goals、work 队列与节点心跳
facet fleet status --config ./fleet.json

# 5) 控制面常驻（Mac/Linux 可交给 launchd/systemd）
facet fleet up --config ./fleet.json

# 6) worker 节点常驻（Windows 可交给计划任务；等价于带配置的 facet work up）
facet fleet node up --config ./fleet.json
```

相对路径（`controller.repo`、`controller.packsDir`、`node.projects.*`）一律相对于配置文件所在目录解析，因此整个部署目录可以打包复制到另一台机器。

## 3. 配置字段（schema `facet-fleet/1`）

一份文件可只写 `controller`（控制机）、只写 `node`（worker），或两段都写。未写的值沿用现有环境变量/默认值；配置里显式写的值优先。

### controller

| 字段 | 说明 |
|---|---|
| `goalUrl` | Goal Loop PG 连接串（`facet goal` 的库） |
| `workUrl` | Work 账本 PG 连接串（可带 `?schema=fleet`） |
| `repo` | 控制机上的中央 clone 目录（用于合并节点交付分支、跑验证） |
| `packsDir` | 可选，packs 目录 |
| `space` | work/goal 空间名，默认 `tide`（模板） |
| `project` / `node` / `role` / `harness` | 可选，透传给 `goal drive` |
| `pollMs` | 轮询间隔，默认 `15000` |
| `maxSteps` | 单次 `goal drive --max-steps`，默认 `12` |
| `gitDelivery.remote` | 节点交付使用的 git remote（HTTP smart git / 裸库地址） |
| `gitDelivery.required` | 无交付是否判失败（默认 `true`） |
| `gitDelivery.branchPrefix` / `baseRef` | 交付分支前缀与基线分支，默认 `facet-work/` / `main` |

### node

| 字段 | 说明 |
|---|---|
| `workUrl` | Work 账本 PG 连接串 |
| `node` | 节点 id（心跳/租约持有者） |
| `space` | 账本空间名 |
| `capabilities` | 节点能力标签数组（如 `["windows","doubao-cdp"]`） |
| `projects` | project id → 本机工作区绝对/相对路径映射 |
| `harness` / `acpSpec` | ACP harness 名称，或完整 ACP spec（字符串或对象）；`acpSpec` 里的 harness 优先生效 |
| `intervalMs` | worker tick 间隔，默认 `30000` |
| `tickTtlMs` / `taskTtlMs` / `nodeStaleMs` | 可选，透传 `facet work up` 的租约/心跳参数 |
| `gitDelivery.enabled` / `remote` / `baseRef` / `branchPrefix` / `reset` / `timeoutMs` | worker 侧 Git 交付准备配置 |

`controllerEnv()` / `nodeEnv()` 只做一件事：把上面字段映射成现有 `FACET_*` 环境变量（`FACET_GOAL_DATABASE_URL`、`FACET_WORK_STORE_URL`、`FACET_WORK_SPACE`、`FACET_WORK_NODE`、`FACET_WORK_ACP_SPEC`、`FACET_WORK_GIT_*`、`FACET_GOAL_DELIVERY_*` 等），不引入第二套配置读取逻辑。

## 4. 命令行为

- `fleet init`：原子写入模板；文件已存在时拒绝覆盖，需 `--force`。
- `fleet doctor`：输出 `fleet-doctor/1` 结构化 `checks`，连接串中的密码脱敏为 `***`；任一 error 级检查失败退出码 1，warn 不阻塞。
- `fleet status`：输出 `fleet-status/1`：按 `--space`（或配置）列 goals（含统计和 open round）、work 任务计数与最近 50 条（按更新时间倒序）、节点上下线（按 `heartbeatAt + staleAfterMs`），以及 `controllers`（当前 leader / standby，来自 `pg_stat_activity` 的 `application_name` 观测，并合并 `fleet_leader_status` 的选举器自检/降级快照）。
- `fleet up`：常驻轮询 active goals；逐个调用 `goal drive`；单 goal 异常只记入 `totals.errors` 不拖垮循环；每拍输出一行 `fleet_controller_tick` JSON；支持 `--poll-ms` / `--max-cycles` / `--max-duration-ms` / `--max-steps` / `--space` / `--goal`（只驱动指定目标）以及 SIGINT/SIGTERM 优雅停止。核心循环在 `lib/fleet-controller.js`，可被万星直接调用。

### 控制面多副本选主（HA，us-wxr-controller-ha）

同一个 `space` 的多个 `fleet up` 副本是主备关系，**任意时刻只有一个 leader 驱动 goal**，其余副本处于 standby 待命：

- 选主原语是 PostgreSQL **会话级** advisory lock（`pg_try_advisory_lock(7102, hashtext('fleet-controller:<space>'))`），由一条专用连接持有；不引入 Raft/etcd。锁按 `space` 隔离，不同 space 互不阻塞。
- 启动时两个副本同时抢锁，PG 保证只有一个会话成功；其余副本保持连接并按 `--leader-retry-ms`（默认 `2000`，最小 `100`）轮询抢锁，期间只输出 `fleet_controller_standby` JSON 行，不 list / 不 drive 任何 goal。
- leader `kill -9` 时 TCP 连接关闭 → PG 释放会话锁 → 下一个 standby 轮询即抢到锁成为新 leader（默认重试下远小于 30s 接管预算），输出 `fleet_controller_leader` 行后继续驱动同一批 active goals。
- leader 活着但连接断开（error/end）时立即降级为 standby 并在下一拍重连抢锁；控制器在驱动每个 goal 之前都检查 `isLeader()`，被剥夺的副本不会开始新轮次。已经在途的 round work 由 work 账本租约（`acquireLease` / generation）围栏，不会被执行两次：新 leader 看到同一 round 的 work task 处于 `working`/`leased` 时只记 `waiting_work`，不会重置 task 或另开 round。
- 优雅退出（SIGINT/SIGTERM）时释放 advisory lock 并关闭选举连接；`--instance-id`（或 `FACET_FLEET_INSTANCE_ID`）标识副本，默认 `<hostname>-<pid>`；连接上的 `application_name` 为 `facet-fleet-leader:<space>:<instanceId>` / `facet-fleet-standby:<space>:<instanceId>`（截断到 63 字节）。
- `fleet status` 的 `controllers` 块直接回答“现在谁是 leader”：`{ available, source: "pg_advisory_lock", lockKey, space, leaderCount, leader, leaders, standbys, replicas }`，PG 不可达时 `available: false` 并带 `error`，不编造 leader。
- `fleet up` 的 `--max-cycles` 只计 leader 驱动轮次；standby 轮询次数单列在摘要的 `standbyPolls`（以及 `leaderTransitions` / `leadershipLosses` / `leadership` 快照）。

### 网络分区下 leader 快速失效（us-wxr-leader-partition）

TCP 分区（连接仍在但语句/心跳无响应）不会触发 `error`/`end` 事件，leader 不能只信任 advisory lock：

- leader 在任期间由 elector 跑应用层心跳自检（`SELECT 1 AS leader_heartbeat`）：后台 watchdog 每 `leaderHeartbeatMs`（默认 5s，或 `leaderCheckTimeoutMs / 2` 取小）检查一次，每次 `poll()` 也会同步复核；单次检查以 `leaderCheckTimeoutMs` 为截止期限（默认 `10000ms`，硬上限 `30000ms`——配置超过 30s 预算会被钳到 30000）。
- 心跳超时/报错（或注入时钟显示距上次成功心跳超过自检超时）时，leader **立即自我降级 standby**（`losses+1`，`lastError` 记录 `leader heartbeat timeout after <N>ms` / `leader heartbeat stale after <N>ms`），同步销毁分区连接套接字且不等待 `end()`；控制器下一拍看到 `isLeader() === false` 后只输出 `fleet_controller_standby`，不再 list/drive 任何 goal。
- 分区恢复后该副本按正常轮询重新连接并重新参选：若旧 leader 的 PG 会话仍被服务端记为持锁（直到 TCP keepalive/服务端清理），其他副本抢不到锁（此刻 0 个 leader，而非 2 个）；服务端释放旧会话锁后 standby 接管，旧 leader 重连后只做 standby 直到持有者释放锁。任意时刻至多一个 leader。
- 新建选举连接（及 status 观测连接）的配置由 `fleetLeaderConnectionConfig()` 构造并传给 `createClient`：`keepAlive: true`、`keepAliveInitialDelayMillis: 5000`（≤10s 预算）、`connectionTimeoutMillis: 5000`，连接对象配置可直接断言。
- `fleet up --leader-check-timeout-ms <N>`（100..30000，默认 10000）调整自检超时；默认值配合 5s 心跳间隔使分区自我降级落在 30s 预算内（最坏约 15s，不等控制器轮询间隔）。
- 验收：`test/fleet-leader-partition.test.mjs` 用可注入时钟 + 内存 PG 连接替身模拟分区（语句/心跳挂起、旧会话仍占锁直到服务端清理），覆盖 A1（自我降级/停止驱动/恢复重选/同刻至多一 leader/控制器门控/看门狗不依赖 poll）与 A2（连接配置 keepalive 断言）。

### leader 自检与降级快照（us-wxr-leader-observability）

`fleet status` 的 `controllers` 不再只能看到 `pg_stat_activity` 里最后一次写入的 `application_name`，而是合并每个副本选举器发布的运行时快照：

- 每个 elector 在获得/失去领导权、心跳成功、自降/连接错误与每次 standby 轮询时，把快照 best-effort 发布到 `fleet_leader_status` 表（按 `(space, instance_id)` upsert；独立状态连接 `facet-fleet-status:<space>:<instanceId>`，不占用选举连接、不被选举流程 await，写失败只退避重试，不阻塞/不打断选主与自降；超过 7 天的旧行在建连时清理）。字段：`role`、`is_leader`、`leader_check_timeout_ms`、`leader_heartbeat_ms`、`losses`、`heartbeat_at`、`last_error`、`updated_at`。
- `readFleetControllers` 读取 `pg_stat_activity`（存活成员/pid/connectedAt 的唯一地面真值）并合并同 `(space, instanceId)` 的快照；每个 `leader` / `leaders[]` / `standbys[]` / `replicas[]` 条目在保留既有字段（`role`/`instanceId`/`space`/`pid`/`state`/`connectedAt`）的同时新增 `isLeader`、`leaderCheckTimeoutMs`、`leaderHeartbeatMs`、`losses`（自降次数）、`heartbeatAt`（最近成功心跳时间，ISO 字符串；非 leader 为 `null`）、`lastError`（如有）与 `snapshotAt`（快照写入时间）。`replicas` 是每个存活副本一份的合并视图。
- 快照里的 `role`/`isLeader` 覆盖 `pg_stat_activity` 里可能过期的 `application_name`：分区自降后旧 PG 会话仍可能挂着 `facet-fleet-leader:...`（直到 keepalive/服务端清理），合并视图仍把该副本显示为非 leader（`role: "standby"`、`isLeader: false`），`losses` 递增且 `lastError` 记录 `leader heartbeat timeout after <N>ms`；standby 绝不会被显示为 leader。`lastError` 会保留到下次重新获得领导权（不会在 standby 重连轮询时被清空），便于事后诊断。
- 快照平面自身的状态是显式字段而不是静默降级：`controllers.snapshot = { available, publishedCount, staleCount, orphanCount, orphans[], error? }`。表尚未创建（`42P01`）或读取失败时 `available: false` 且带 `error`（code/message），每个副本条目 `snapshotAvailable: false` —— 过去这种情形会读成「没有 losses、没有 lastError」的健康副本，正是要淘汰的静默降级。
- 陈旧快照会被标出来：条目带 `snapshotAgeMs`、`snapshotStale` 与 `staleThresholdMs`（阈值 = `max(30s, 3 × 该副本 leaderCheckTimeoutMs)`）。被 `kill -9` 或长期无心跳的副本不再冒充当前状态。
- 进程 `kill -9` 后不在 `pg_stat_activity` 里的副本不会出现在 `controllers` 条目中，但它残留的状态行不再被静默丢掉：`snapshot.orphans[]` 列出 `{ instanceId, role, isLeader, losses, snapshotAt, snapshotStale, reason: "no_live_session" }`，`orphanCount` 给出条数。
- 降级时间线（append-only）：每次 role 变化或 `losses` 递增都往 `fleet_leader_status_history`（`space, instance_id, event, role, is_leader, losses, last_error, heartbeat_at, at`）追加一行，`event ∈ {leader, standby, promoted, demoted, self_demoted}`；同一状态重复心跳不写行，避免刷屏。`fleet status --history N` 额外输出 `leaderHistory.rows`（新到旧，上限 500），表不存在时返回 `available: false` 而不是假装「没有降级」。旧行与状态表一起按 7 天保留期在建连时清理。
- 验收：`test/fleet-leader-observability.test.mjs` 用内存 PG 替身与本机真实 PostgreSQL 临时库覆盖 A1（leader+standby 的 `controllers` 字段与旧 JSON 字段兼容）、A2（分区自降后非 leader、`losses=1`、`lastError` 含 heartbeat timeout、旧 pg_stat_activity leader 行仍存在时也不显示为 leader、standby 不显示为 leader）、A3（陈旧快照标记/`snapshot.available=false` 带 error/kill -9 残留行为 orphan）与 A4（时间线在 role 变化与 losses 递增时追加、同状态不重复写）；`facet/cli/fleet-commands.test.mjs` 验证 `fleet status` CLI 输出保留这些字段。

### 共享租户配额账本的运维入口（`fleet tenant-quota`）

租户配额账本（`agent-runner` 的 `agent_runner_tenant_*` 表）不在 Goal Loop 库里，所以这个子命令显式取账本库，并复用 runner 自己的账本模块（规则不复制一份）：

```
facet fleet tenant-quota --url <pg url> [--schema <name>] [--json]           # 快照：租户/活跃槽位/等待/权重/冲突
facet fleet tenant-quota --url <pg url> --tenant acme --max-concurrent 2 --weight 3
facet fleet tenant-quota --url <pg url> --tenant acme --max-concurrent 5 --force
```

- 连接串默认取 `AGENT_RUNNER_TENANT_QUOTA_PG_URL`，schema 默认取 `AGENT_RUNNER_TENANT_QUOTA_PG_SCHEMA`（默认 `public`）——必须与 agent-runner 完全一致，否则读到的是另一份账本。
- 声明与既有策略相同 → `declared.unchanged: true`（幂等）；不同且未加 `--force` → 不覆盖，写一条冲突记录（`agent_runner_tenant_policy_conflicts`，可通过快照 `policyConflicts` 查），stderr 输出结构化 `POLICY_CONFLICT`（带 `existing`/`requested`/`conflictId`），**退出码 3**；`--force` 才覆盖并在 `declared.previous` 里回报旧值。
- `--tenant` 不给 `--max-concurrent`、或缺连接串 → 用法错误，退出码 2。
- 常驻 runner 侧的同一套策略/冲突逻辑（含 `AGENT_RUNNER_TENANT_SLOT_TTL_MS` / `AGENT_RUNNER_TENANT_SLOT_HEARTBEAT_MS` / `AGENT_RUNNER_TENANT_SLOT_SWEEP_MS` / `AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS`）见 `agent-runner/tenant-quota-ledger.mjs`。

### 其余行为

- `fleet node up`：把 `node` 段映射为 `FACET_WORK_*` 与 `--store/--node/--space/--capabilities/--projects/--harness/...` 参数后委托现有 `workMain`（`facet work up`）；额外支持透传 `--root/--space/--harness/--interval-ms/--tool-*` 等参数。

通用选项：`--config <path>`（优先级：`--config` > `FACET_FLEET_CONFIG` > `$FACET_ROOT/fleet.json` > `~/.facet/fleet.json`）、`--json`、`--help`。参数用法错误退出码 2，错误信息为 stderr 上一行 JSON。

## 5. 从旧脚本迁移

1. 按旧 `goal-driver.sh` 和 `work-node.cmd` 里的值生成 `fleet.json`（连接串可只放环境变量/密钥文件，配置用 `FACET_FLEET_CONFIG` 引用）。
2. `fleet doctor --role all` 必须 `healthy: true`。
3. `fleet up --max-cycles 1` 空跑确认能连 PG 且当前 active goals 数量符合预期。
4. 停掉旧服务（launchd `com.finddata.facet-fleet-goal-driver` / Windows `FacetWorkNode`），换成：
   - 控制机：`facet fleet up --config <path>`（launchd/systemd 保持进程存活即可）
   - 节点：`facet fleet node up --config <path>`（Windows 计划任务保持进程存活即可）
5. `fleet status` 观察 goals 推进与节点在线。

## 6. 万星（Constellation）复用约定

- 万星托管/云 Runner 直接调用 `runFleetController()`（或启动带 `fleet.json` 的 `facet fleet up` / `fleet node` 进程），不复制轮询/重试/状态分类逻辑。
- Goal Loop、Work 账本、租约、交付合并、验证闸门仅此一份实现；万星负责云端部署、节点/沙箱生命周期、认证、计费、控制台、日志监控、模型网关。
- 控制循环返回的 `facet-fleet-controller/1` JSON 进度与事件是稳定观测面，可直接接入万星日志/指标。

## 7. 代码与测试位置

- `lib/fleet-config.js`：配置校验、模板、路径/env 映射、URL 脱敏
- `lib/fleet-controller.js`：可复用控制面轮询循环（含 leadership 门控：standby 不驱动、逐 goal 检查 `isLeader()`）
- `lib/fleet-leader-election.js`：PG advisory lock 选主（`createFleetLeaderElector` / `readFleetControllers`）；心跳自检 + watchdog 分区自我降级、`fleetLeaderConnectionConfig`（keepalive ≤10s）；`createFleetLeaderStatusPublisher` 发布 `fleet_leader_status` 快照并由 `readFleetControllers` 合并输出
- `facet/cli/fleet-commands.mjs`：`facet fleet init|doctor|status|up|node`（`--leader-check-timeout-ms`）
- `facet/cli/facet.js`：CLI 路由与帮助
- 测试：`test/fleet-config.test.mjs`、`test/fleet-controller.test.mjs`、`test/fleet-leader-election.test.mjs`、`test/fleet-leader-partition.test.mjs`（分区自我降级 A1 / keepalive 配置 A2）、`test/fleet-leader-observability.test.mjs`（leader 自检/降级快照 A1/A2）、`facet/cli/fleet-commands.test.mjs`、`test/fleet-controller-ha.test.mjs`（真实 PG + 两个真实 `fleet up` 进程：A1 单 leader/standby，A2 kill -9 后 30s 内接管且 round work 不重复执行）

```bash
node --test test/fleet-config.test.mjs test/fleet-controller.test.mjs test/fleet-leader-election.test.mjs test/fleet-leader-partition.test.mjs facet/cli/fleet-commands.test.mjs
node --test test/fleet-controller-ha.test.mjs   # 需要本机 PostgreSQL（同既有 PG 测试的跳过条件）
```