---
stories: [us-tide-supersede-retires-ghosts]
---

## Stories

- us-tide-supersede-retires-ghosts

# Proposal: tide-ghost-change-dispatch-guard — 幽灵 change（台账有行、change 目录全无）不再被派发，测试不再污染真实台账

## Why（2026-12-19 10:37 巡检 #4 实测）

- 10:01–10:08 连着 4 个 change `paas-only`、`probe-change`、`ch-seed`、`ch-drain` 被 pull-plan
  派到槽位：`tide-run-backlog` 自己打出 `⚠ change dir missing` 仍按 legacy 建 3 张卡
  （implement/review/verify）开 lane 跑——12 槽占 4（live 24/24、free=0，drive 整拍
  `no free slot this round`），4 个 worker 各烧 30–40 分钟。
- 更早的 04:34–07:38 还冒出 4 个同类 change：`legacy-a`、`same-id-new-content`、
  `paas-only-mxq5rx50f187`、`shared-change`（台账 ready，pull-plan 里还在，随时再被领）。
- 这些名字全是测试夹具名（`tide-slot-runner.test.mjs` 的 ch-seed/ch-drain、
  `test-tide-stories.mjs` 的 probe-change、`tide-drive-first-dispatch.test.mjs` 的
  same-id-new-content…）。实锤：`bl-probe-lifecycle-1797566930065 | probe-change | queued |
  probe-wave | 2026-12-18 12:08:50` —— `scripts/test-tide-stories.mjs` 的
  `us-tide-card-lifecycle-intervention.A1` 用 `process.env.TIDE_DB || ~/.facet/tide.db`
  直接 INSERT 一张合成卡进**生产台账**，DELETE 没跑到就留成 queued。drive 的 changeIds 来自
  `SELECT DISTINCT change_id FROM task_ledger WHERE status IN ('ready','queued','offered','blocked')`
  → 幽灵 change 被当活派。
- 两层缺陷：① drive / run-backlog 不核对 change 目录是否存在（`tide reconcile` 能看到
  superseded/orphaned，但只看不动，派发面没接线）；② 测试脚本默认写生产台账。
- 巡检 #4 已用 `tide cancel` 把 8 个幽灵 change 的 26 行（4 running + 16 queued + 4 ready +
  1 行测试遗留 `bl-probe-lifecycle-1797566930065`）逐张取消止血；根因按 tide 流程修（本 change）。

## What Changes

1. **幽灵 change 不派发**：`tide-drive.mjs` 组装 `changeIds` 后，对「任何 openspec 根
   （本仓与卫星仓，含 archive）都找不到该 change 目录」的台账 change 记具名 skip
   （`ghost_change_no_dir`），不得进 `planRound` 的 launch / pull-plan。
2. **run-backlog 拒绝无目录 legacy 派发**：`tide-run-backlog.mjs` 发现 change 目录缺失时
   MUST 具名拒绝（退出码非 0，错误码 `change_dir_missing`），不再打印 `⚠ change dir missing`
   还建 3 卡 legacy 占位 backlog。
3. **测试不写生产台账**：`scripts/test-tide-stories.mjs` 不再默认写 `~/.facet/tide.db`
   （未设 TIDE_DB 时用临时副本或拒绝）；合成的 `bl-probe-lifecycle-*` 卡在 finally 里必删，
   任何失败路径不得在真实台账留下 queued/ready 行。

## 判据（能红能绿）

- 夹具台账：一条 queued 行 change_id=`ghost-x`、openspec 根无该目录 → drive 不把 `ghost-x`
  写进 pull-plan（skip 具名 `ghost_change_no_dir`）；同夹具里目录存在的 change 照常入计划。
- `tide-run-backlog --changes ghost-x` 对无目录 change → 非 0 退出、报 `change_dir_missing`，
  台账不新增波次/卡（正例：目录存在的 change 正常）。
- `scripts/test-tide-stories.mjs` 未设 TIDE_DB 时不触碰 `~/.facet/tide.db`；即使中途抛错，
  合成的 `bl-probe-lifecycle-*` 行也被清掉。

## Out of scope

- 不清理既有历史幽灵行（巡检 #4 已 cancel 止血）；不改 reconcile 分类；不改 gate 判词。