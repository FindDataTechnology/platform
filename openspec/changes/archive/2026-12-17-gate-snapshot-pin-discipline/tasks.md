# 任务：gate-snapshot-pin-discipline

## 1. 立项（提案岗）

- [x] 1.1 立账四件套 + 规格增补：`proposal.md`（Why 带远端 main 字节与真实负向对照）、`design.md`（六条决策 + 纯判据契约 + 迁移路径）、`tasks.md`、`tasks.yaml`（5 张可派发卡），新增 `specs/tide-gate-snapshot-pin/spec.md`（3 条 Requirement / 7 条 Scenario）— **verify**: `openspec validate gate-snapshot-pin-discipline --strict` → `is valid` rc=0；`TIDE_WHITELIST_DUMP=1 node scripts/tide-run-backlog.mjs --changes gate-snapshot-pin-discipline --dry-run` → 6 card(s) planned，白名单含 `openspec/changes/gate-snapshot-pin-discipline/`（spec delta 随变更入提交）
  - **证据**: `proposal.md`（负向对照三臂：`d764789bf`/`2440f93fa` → base_of；相等 → equal；`b40ebe6ff`/`2440f93fa` → covers，均本仓实测）· `design.md` D1-D6 · `specs/tide-gate-snapshot-pin/spec.md` 三条 Requirement / 七条 Scenario（`openspec show --deltas-only` 解析 3(3)/2(2)/2(2)）
  - **复跑**: `openspec validate gate-snapshot-pin-discipline --strict` → `Change 'gate-snapshot-pin-discipline' is valid`；`loadTaskPlanFile` 读 `tasks.yaml` → 5 tasks（1.1,2.1,2.2,2.3,3.1）无错

## 2. 判据与接线

- [ ] 2.1 纯判据模块 `server/tide-snapshot-pin.js`：`snapshotRelation({judgedSha, snapshotBaseSha, isAncestor})` → `equal|covers|base_of|unrelated|unproven`；`parseSnapshotBaseFromMessage`；`ciVerdictForRelation` — **verify**: `node --test server/tide-snapshot-pin.test.js` 覆盖三臂（真实 sha：`d764789bf`/`2440f93fa` base_of、相等 equal、`b40ebe6ff`/`2440f93fa` covers）+ 两个负例（缺 sha → unproven、isAncestor null → unproven）
- [ ] 2.2 `scripts/tide-regate.mjs`：`--ci-snapshot` 解析快照基线（`gh api …/commits/<sha>` 或 `--ci-snapshot-base`），`equal|covers` 之外 exit 2 点名两 sha，不写 `task.gate`、不结算；`snapshotPin` 四字段进 ci evidence；`scripts/settle-collected.mjs` 透传 `--ci-snapshot-base` — **verify**: `node --test scripts/test-tide-regate-snapshot-pin.mjs`（真 sqlite 夹具 + `--dry-run`：base_of → exit 2 且无事件；covers → 事件含四字段）
- [ ] 2.3 `server/tide-gate-probes.js` + `server/tide-dispatch.js`：dispatch 回退先证明 `base ≤ judged`，标 `relation:"branch_point"`；不成立 → `unknown` 点名两 sha — **verify**: `node --test server/tide-gate-probes.test.js server/tide-snapshot-pin.test.js` 全绿（既有 12 例不回归 + 新增 2 例）

## 3. 真数据验收

- [ ] 3.1 验证岗在真仓跑三臂并落证据 `openspec/changes/gate-snapshot-pin-discipline/notes/2026-12-12-snapshot-pin-real-data.md`：`git merge-base --is-ancestor` 三组命令原文 + `tide-regate --merged d764789bf --ci-snapshot <2440f93fa 那笔> --dry-run` 的 exit 2 原文；随后 `openspec validate gate-snapshot-pin-discipline --strict` 仍 rc=0 — **verify**: note 含 `2440f93fa` 与两条 rc 值；strict 绿
