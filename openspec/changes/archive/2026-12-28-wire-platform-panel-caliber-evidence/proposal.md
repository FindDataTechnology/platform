---
lane: fix
stories:
  - us-wp-panel-caliber-visible
---

# Change: wire-platform-panel-caliber-evidence

## Why

`us-wp-panel-caliber-visible`（看板每块面板自带取数时间，陈旧显式可见）的实现已经落地在兄弟仓
`fd-wire`：`a733246` 给每块面板的快照盖自己的 `as_of`，`85885e9` 在 `DashboardPane` 由刷新响应
派生 `panelStatus`、由 `DashboardRenderer` 给 kept 面板渲染陈旧徽章（真实取数时刻，或「取数时间未知」）。
但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而
持续把它列为 story gap，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的 fd-wire 看板行为，不改故事正文与
ready 状态（不把故事标成 verified）。

## Stories

- `us-wp-panel-caliber-visible` — 看板每块面板自带取数时间，陈旧显式可见。

## What Changes

- 在 `product-blueprints/wire-platform.yaml` 的 `us-wp-panel-caliber-visible` 故事上登记
  `links.changes: [wire-platform-panel-caliber-evidence]`，并追加蓝图 history v3。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把两条验收场景 `A1` / `A2` 绑定到
  可复跑探针。
- 新增 `scripts/test-wire-platform-panel-caliber.mjs` + `scripts/wire-panel-caliber-probe.py`：
  - 后端：真实运行兄弟仓 `fd-wire/api` 的 `pytest tests/test_query_contract.py -k TestPerPanelAsOf`
    （3 例）与 `wire-panel-caliber-probe.py`（真实调用 `refresh_spec_with_contracts` + 内存 sqlite：
    kept 保留旧 `as_of`、无 `as_of` 快照不编造时间、正常刷新两次 `as_of` 依次前进且不残留上一轮）；
  - 前端：真实运行兄弟仓 `fd-wire/web` 的 `vitest run src/console/dashboard/DashboardRenderer.test.tsx
    -t "逐面板陈旧标记"`（3 例：kept 带真实取数时刻徽章、kept 无时刻说「未知」、refreshed 不误标）；
  - 接线：核对 `DashboardPane` 由当前刷新响应重算 `panelStatus` 并把 `p.as_of ?? null` 传给
    `DashboardRenderer`，徽章位于面板卡 DOM（`data-panel-id`）内、受 `stale?.kept` 门控，
    中文/英文文案分别含「陈旧 · 取数时间未知」/「Stale · fetch time unknown」。
- 新增 `specs/wire-platform-panel-caliber/spec.md` 规格增量，锁住看板逐面板取数时间与陈旧徽章口径。

## Non-goals

- 不改兄弟仓 `fd-wire` 的 `query_contract.py` / `DashboardPane.tsx` / `DashboardRenderer.tsx`；
- 不改 `product-blueprints/wire-platform.yaml` 的既有故事正文与 ready 状态；
- 不在本仓重复实现看板渲染器。

## Impact

- 文档：`product-blueprints/wire-platform.yaml`、`openspec/changes/wire-platform-panel-caliber-evidence/*`。
- 测试：`scripts/test-wire-platform-panel-caliber.mjs`、`scripts/wire-panel-caliber-probe.py`
  （依赖兄弟仓检出或 `FD_WIRE_ROOT`；兄弟仓/运行依赖缺失时探针报红而非放绿）。