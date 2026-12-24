---
stories: [us-tide-direction-residue]
lane: deep
---

# Proposal: tide-direction-residue — 方向变化后的残留代码与 worktree 可追溯清收

## Stories

- `us-tide-direction-residue` — 方向变化后的残留代码与 worktree 可追溯清收

## Why

方向演进（`tide direction plan/apply`）只决定 change「还做不做」：keep 保留、quarantine 隔离、superseded/cancelled 终态。但物理残留——`paas-tide-pump-wt-drive-*-wt`、`paas-tide-drive-*-wt`、`~/.facet/worktrees/paas-tide/*` 中的 worktree、分支和未提交 WIP——此前只有通用 GC / sweep 按「已合并/净树/磁盘水位」回收。方向变更后，一个做到一半的 change 可能：

1. 被 quarantine 后 worktree 仍被误当真；或被粗放删除而丢失未提交改动；
2. 已 superseded/cancelled/archived 的 change 留下大量孤儿 worktree，占磁盘/干扰盘点；
3. 即使清理也没有一份可追溯账本说明「删了什么、当时 HEAD 是哪、未提交文件是什么」。

## What

- **纯内核** `lib/direction-residue.js`：
  - `parseWorktreeListPorcelain` / `isResidueWorktreePath` / `matchChangeIdForWorktree`（精确或唯一前缀，歧义 null）；
  - `classifyResidueAction` 确定性优先级：out_of_scope → worktree_locked → live_lane → inspect_failed → unknown_change → keep=preserve → quarantine=freeze → superseded/cancelled 或 phase archived/cancelled/landed=archive-remove → active_change=preserve；
  - `buildResidueInventory` / `planResidue`（`tide-direction-residue-plan/v1`）、`parseLiveProcessesFromPs`、`validateResiduePlanRow`（apply 前 fail-closed 重校验）。
- **IO 操作** `lib/direction-residue-ops.js`：
  - `captureResidueSnapshot`：写 `tracked.patch`（`git diff --binary HEAD`）、`untracked/`、`status.txt`、`manifest.json`、`manifest.sha256`（含每个文件 sha256）；
  - `preserveResidueRef`：`refs/tide-residue/<changeId>/<ts>` 钉住 HEAD（不覆盖既有 ref，不删分支）；
  - `removeWorktree`：`git worktree remove --force`。
- **PG 追溯台账** `lib/direction-residue-store.js` + `scripts/tide-pg-migrate.sql` 第 24 节：
  - 表 `direction_residue_events`（append-only）：`change_id/action/status/worktree_path/branch/head_sha/dirty/dirty_files/archive_ref/snapshot_path/snapshot_sha256/plan_file/reason/detail/created_at`；
  - `ensureDirectionResidueTable` / `recordResidueEvent` / `listResidueEvents` / `activeResidueChangeIds`（PG active task claim + running ledger/queue 视为 live lane）。
- **CLI** `scripts/tide-direction.mjs` + `scripts/tide.mjs`：
  - `tide direction residue list|plan [--json] [--root]`
  - `tide direction residue apply --from <plan.json> [--dry-run] [--json] [--snapshot-dir]`
    - quarantine 只写 `freeze/frozen` 事件，不移动/不删文件；
    - 终态且非 live/locked：快照 → 存档 ref → remove worktree → 写 `archive-remove/removed` 事件；失败写 `failed`，漂移写 `skipped`，绝不继续删；
  - `tide direction residue history [--change <id>] [--limit N] [--json]`。
- **流程模板** `lib/tide-flow-templates.js`：`tide-direction` 升 v2，新增 `direction-residue` 节点（确定性、默认 tide-steward、mode align）、`direction-residue-clean` gate、`residue-audit-record` docs contract；verify 前移为 after direction-residue；`docs/development-flows.md` 更新操作与安全边界。
- **蓝图 / change**：`product-blueprints/tide.yaml` v56 新增 `us-tide-direction-residue`；新建本 change 登记。
- **测试**：`lib/direction-residue.test.mjs`（纯内核）、`scripts/test-tide-direction-residue.mjs`（真实 git worktree 快照/ref/remove + store 假 DB）、`scripts/test-tide-flow-templates.mjs` 更新节点断言。

## Out of scope

- 不自动清理 unknown_change / 非 Tide drive 路径 / 主树 / 临时 merge 树；这些一律 skip，留人工判断。
- 不改变既有 `tide-worktree-sweep.mjs` / `tide-worktree-gc.mjs` 行为（本机制为方向残留的显式、可审计路径）。
- 不删除分支、不清理远端 ref、不自动 prune 目录；不触碰 live lane 或 locked worktree。
- 不启动泵、不消耗 LLM 额度。

## 验证

- `node --test lib/direction-residue.test.mjs scripts/test-tide-direction-residue.mjs scripts/test-tide-flow-templates.mjs`
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/tide.yaml`
- `node scripts/check-product-blueprint.mjs changes --strict --self paas-tide`
- `node scripts/tide.mjs direction residue --help`
- `TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_DATABASE=tide TIDE_PG_USER=chengsishi node scripts/tide-direction.mjs residue list --json --root .`
- `node scripts/tide-flow.mjs show tide-direction --json`
- `node scripts/tide-direction.mjs residue plan --out <tmp>/residue-plan.json` + `residue apply --from <tmp>/residue-plan.json --dry-run`
- 真实 PG：`residue apply` 后 `residue history --json` 可读到 `direction_residue_events` 行。