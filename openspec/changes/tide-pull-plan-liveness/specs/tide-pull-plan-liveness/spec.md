# tide-pull-plan-liveness delta

## ADDED Requirements

### Requirement: 槽位 worker 起 lane 前 MUST fail-closed 同步 origin/main

`scripts/tide-slot-worker.mjs` 复用 lane worktree 前 SHALL fetch 并合并 `origin/main`；脏树 MUST 先以
`git stash push -u -q` 保存改动再 merge；merge 冲突 MUST 将旧 HEAD 存到 `tide-quarantine/<slug>-<ts>` 并
`reset --hard origin/main` 后以干净新码继续；stash/merge 自愈仍失败时 MUST 隔离重建 worktree 或拒绝启动
（fail-closed），MUST NOT 在旧代码树上启动 lane。

#### Scenario: A1 stash -u 与冲突隔离

- **WHEN** 检查 `scripts/tide-slot-worker.mjs` 的 worktree 同步段
- **THEN** 存在 `"stash", "push", "-u", "-q"`、`"merge", "origin/main", "--no-edit", "-q"` 与 `tide-quarantine` 分支备份；不再有仅告警仍启动旧树的 fail-open 路径

### Requirement: PULL 模式 MUST 单一派发路径且 pull-plan TTL 覆盖长拍

`scripts/tide-drive.mjs` 在 PULL 模式下 SHALL 只发布 pull-plan、MUST NOT 直接 `spawnLane`；
`scripts/lib/pull-plan.mjs` 的默认 TTL MUST 至少 30 分钟，30 分钟内未过期条目 MUST 保留、超过 MUST 过期。

#### Scenario: A2 pull-plan TTL 行为

- **WHEN** `mergePlan` 合并 25 分钟前与 31 分钟前的旧条目
- **THEN** 25 分钟前条目保留，31 分钟前条目丢弃；新条目按 mode 优先级排序

### Requirement: 槽位 MUST 由独立 10s 守护补足到 TIDE_SLOT_TARGET

launcher SHALL 通过 `scripts/tide-slot-supervisor.sh` 独立补槽（单实例 pidfile
`~/.facet/dispatch/slot-supervisor.pid`），每 10s 检查并以 `TIDE_SLOT_TARGET` 补足常驻
`tide-slot-worker.mjs`，不得等待 drive 拍首。

#### Scenario: A3 独立补槽脚本存在且可判读

- **WHEN** 检查 `scripts/tide-slot-supervisor.sh`
- **THEN** 脚本可执行、引用 `TIDE_SLOT_TARGET` 与 `tide-slot-worker.mjs`，并以 pidfile 保证单实例

### Requirement: drive 规划热路径 MUST NOT 逐 change 全表扫描 task_events

`scripts/tide-drive.mjs` MUST 在进入逐 change 规划前一次性预计算 `forced_redo` 与最近 block 时间；
PULL/manual 模式 MUST 跳过 `RESERVED` 的逐 merge-change `tide admit` 扫描，确保主拍在 420s 内写出 pull-plan。

#### Scenario: A4 无逐 change LIKE 扫描且 pull/manual 跳过 admit 扫描

- **WHEN** 检查 `scripts/tide-drive.mjs` 规划段
- **THEN** 不存在 `task_id LIKE 'bl-${changeId...` 逐 change 查询；存在 `forcedRedoTaskIdsOf`、`lastBlockAtByChange` 预计算与 `dispatchStrategy.name === "pull"` 跳过 RESERVED 扫描