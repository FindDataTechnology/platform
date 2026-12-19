# multi-host-execution delta

## ADDED Requirements

### Requirement: 领取面全网唯一

同一 `plan_key` 在任意时刻 MUST 只被一个 `(node_id, slot_id)` 持有。领取 MUST 由账本单语句裁决（`pull_claim` 上带条件的 `UPDATE … RETURNING`），MUST NOT 依赖任何单机文件系统上的独占文件。租约回收 MUST 用数据库时间判断，MUST NOT 用执行节点本地时钟。

#### Scenario: 两节点抢同一条计划

- **WHEN** 两个节点各起多个槽位，同时对同一份 `pull_plan` 发起领取
- **THEN** 只有一次领取成功，其余返回空；`task_events` 中该 `plan_key` 只出现一条 lane 启动行

#### Scenario: 持约节点失联

- **WHEN** 持约节点停止心跳超过 `lease_expires_at`
- **THEN** 该 claim 可被其它节点接手，接手方拿到更大 `lease_version`；原节点恢复后晚到的写入被判 `stale_owner` 拒绝

#### Scenario: 本地时钟偏移不改变裁决

- **WHEN** 某节点系统时间比主节点快或慢 5 分钟
- **THEN** 领取与回收结果不变（全部以 DB `now()` 为准）

### Requirement: 节点是账本的一等实体

每条 claim MUST 记录 `node_id`；节点 MUST 定期上报心跳与 `lanes_live`。派发 MUST 校验 `task_ledger.needs ⊆ nodes.capability`，不满足的卡 MUST NOT 落到该节点。

#### Scenario: 能力不足不派

- **WHEN** 一条卡声明 `needs: ["build"]`，而 8 GB 节点的 `capability` 不含 `build`
- **THEN** 该卡不落此节点，落点节点的 capability 包含 `build`

#### Scenario: 心跳停止即视为不可派

- **WHEN** 某节点连续三个心跳周期未上报
- **THEN** 其 `status` 变为 `stale`，调度不再向它派卡，其 `lanes_live` 归零

### Requirement: 分支带节点命名空间，合并单点

lane 分支 MUST 为 `drive/<slug>@<node_id>`；push 前 MUST rebase 到 `task_ledger.base_sha` 之后的最新 main，MUST NOT 强推。合并 MUST 只由主理人回合执行。

#### Scenario: 同一 change 被两节点跑到

- **WHEN** 两个节点对同一 change 各起一条 lane
- **THEN** 第二条被 gate 拒绝并留下 `blocked` 行，原因指名 base 不一致；不会产生两个可合并分支

#### Scenario: 旧命名 worktree 仍可用

- **WHEN** 仓库里存在改造前的 `drive/<slug>` worktree
- **THEN** 该 change 仍被正确复用到既有 worktree，不新建同名分支，不报 pid=undefined
