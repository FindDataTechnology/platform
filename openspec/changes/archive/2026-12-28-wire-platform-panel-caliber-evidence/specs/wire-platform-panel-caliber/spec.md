# Delta for wire-platform-panel-caliber

## Purpose

锁定 `us-wp-panel-caliber-visible`（看板每块面板自带取数时间，陈旧显式可见）故事的两条验收场景判据：刷新后被 kept 的面板保留原快照真实 `as_of` 并渲染陈旧徽章（无 `as_of` 快照显式说「取数时间未知」）（A1）；正常刷新拿到新数据的面板时间戳随新数据前进且不残留上一轮（A2），由真实运行兄弟仓 `fd-wire` 后端 pytest / 场景探针与前端 vitest 的判据支撑。

## ADDED Requirements

### Requirement: 刷新后被 kept 的面板显示陈旧徽章与真实取数时刻
每块面板的快照 SHALL 自带取数时刻 `as_of`（兄弟仓 `fd-wire` 的
`fd_wire_api.artifacts.query_contract.refresh_spec_with_contracts` 在正常刷新时写入本轮时刻）；
刷新后状态为 kept 的面板 MUST 保留原有快照的 `as_of`（真实取数时刻，不拿整板刷新时刻冒充），
没有 `as_of` 的历史快照 MUST 如实为空。`DashboardPane` SHALL 由当前刷新响应派生
`panelStatus`（`kept` 与否 + `p.as_of ?? null`）传入 `DashboardRenderer`；kept 面板 MUST 在面板卡内
渲染陈旧徽章，带 `as_of` 时显示该取数时刻，无 `as_of` 时显式显示「取数时间未知」/「Stale · fetch time unknown」。

#### Scenario: kept 面板带陈旧徽章且不冒充整板刷新时点
- **GIVEN** 一次混合刷新后 p2 面板被 kept、其快照 `as_of=2026-12-01T08:00:00Z`，p3 面板被 kept 但快照没有 `as_of`；渲染测试中 kept 的 b 面板 `asOf=2026-12-04T08:30:00Z`（或 `null`）、refreshed 的 a 面板 `kept=false`
- **WHEN** 真实运行 `refresh_spec_with_contracts`（内存 sqlite + 假引擎）与 `DashboardRenderer` 渲染（`panelStatus` 传入 a/b 状态）
- **THEN** p2 快照与刷新结果都保留 `2026-12-01T08:00:00Z`；p3 快照与刷新结果均不含 `as_of`；渲染出的 b 面板带 `dashboard-panel-stale` 徽章并含 `12-04 08:30`（`asOf=null` 时徽章显式含「未知」），refreshed 的 a 面板不带徽章

### Requirement: 正常刷新后面板时间戳随新数据更新且不残留上一轮
面板正常刷新成功时，快照 `as_of` 与刷新结果 `as_of` MUST 更新为本轮刷新时刻，MUST NOT 保留上一轮
（旧快照或上一次刷新）的时刻；`DashboardRenderer` MUST 只在 `stale.kept` 时渲染陈旧徽章，refreshed
面板不得残留上一轮的陈旧徽章或时间。

#### Scenario: 刷新拿到新数据后时间戳前进且无陈旧徽章
- **GIVEN** 面板 p1 旧快照 `as_of=2026-12-01T08:00:00Z` 且带合法查询
- **WHEN** 先后在 `2026-12-05T10:00:00Z` 与 `2026-12-05T11:00:00Z` 两次真实刷新，并用 `panelStatus` 的 refreshed 条目渲染
- **THEN** 两次刷新后的快照与结果 `as_of` 依次为 `2026-12-05T10:00:00Z` / `2026-12-05T11:00:00Z`，不含更早时刻；refreshed 面板不出现陈旧徽章

### Requirement: 故事场景判据以真实实现执行为证据
`scripts/test-wire-platform-panel-caliber.mjs` SHALL 真实运行兄弟仓 `fd-wire` 的后端 pytest、
`scripts/wire-panel-caliber-probe.py` 与前端 vitest，并核对 `panelStatus` 接线与徽章落位；
兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-wire-platform-panel-caliber.mjs --story us-wp-panel-caliber-visible --scenario A1` 与 `--scenario A2`
- **THEN** 两条命令均退出 0 并输出 `pass us-wp-panel-caliber-visible.A1` / `.A2`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出