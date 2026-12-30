# Delta for controller-leader-election

## Purpose

锁定 `wanxing-runtime` 故事 `us-wxr-controller-ha` 的选主与接管契约：`facet fleet up` 的控制面可以多副本，任意时刻同一 space 只有一个 leader，其余 standby 待命且不驱动 goal；leader 进程被杀后 30 秒内由 standby 接管，该轮在途 work 不被执行两次。

## ADDED Requirements

### Requirement: 同一 space 任意时刻至多一个 leader，其余副本 standby 待命

多个 `facet fleet up` 副本同时启动时，SHALL 通过 PostgreSQL 会话级 advisory lock（`pg_try_advisory_lock(7102, hashtext('fleet-controller:<space>'))`）选出唯一 leader；落选副本 MUST 以 standby 状态待命且 MUST NOT 调用 listActiveGoals / driveGoal 驱动任何 goal。leader 进程被 `kill -9` 后连接关闭，PG 自动释放会话锁，standby SHALL 在下一轮询（默认 2000ms）接管；`fleet status.controllers` MUST 能从 `pg_stat_activity` 读出 leader/standby。

#### Scenario: A1 两个副本同时启动只有唯一 leader
- **GIVEN** 真实 PostgreSQL 与两个同时启动的 `facet fleet up` 副本（replica-a / replica-b）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-controller-ha --scenario A1`
- **THEN** 退出 0：`leaderCount=1`，leader=replica-a、standby=replica-b，且 standby 没有任何 tick 驱动 goal

#### Scenario: A2 leader 被 kill -9 后 30 秒内接管且该轮 work 不重复执行
- **GIVEN** 正在执行一轮 ACP turn 的 leader
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-controller-ha --scenario A2`
- **THEN** 退出 0：`takeoverMs < 30s`（实测百毫秒级），新 leader=replica-b，`acpPrompts=1`、`rounds=1`，该轮 work 只执行一次（新 leader 只记 waiting_work）

### Requirement: 选主原语的编码与缺 PG 降级行为

`fleetLeaderSpace` / `fleetLeaderLockKey` / `fleetRoleApplicationName` SHALL 按 space 隔离且 `application_name` ≤63 字节；缺 PG 配置或连接失败时副本 MUST 以 standby 状态对待并给出明确原因（`snapshot()` 带 reason），并在后续轮询重试；`release()` MUST 立即解锁让等待副本获取。

#### Scenario: 单元用例覆盖编码与降级
- **WHEN** 运行 `node --test test/fleet-leader-election.test.mjs`
- **THEN** 7/7 通过（双副本选主、连接断开降级与接管、release 立即可得、缺 PG/连接失败 standby+原因、锁键与 application_name 编码、`pg_stat_activity` 解码）
