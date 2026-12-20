# tide-slot-hour-window-fallback delta

## ADDED Requirements

### Requirement: 按小时窗选 harness 的共享纯函数

`lib/harness-ladder.js` SHALL 提供 `pickHarnessForWindow({ primary, priority, perHourFor, openedInWindow, creds })`：
主力 harness 未达小时窗上限（`opened >= cap − 2` 才算满；`cap` 仅有限正数有效，`Infinity` / `"unlimited"` /
缺省 = 不限）时 MUST 返回 `primary`；主力满时 MUST 沿 `priority` 找第一个 `creds[name] !== false` 且未满的
harness；一个都没有时 MUST 返回 `primary`（交 admit 诚实拒派）。
`scripts/tide-drive.mjs::roundHarnessChoice` SHALL 委托同一纯函数，行为逐值不变。

#### Scenario: A1 豆包小时窗满（88/90）→ 选 claude

- **WHEN** `priority=["doubao","claude"]`、`perHourFor={doubao:90, claude:"unlimited"}`、
  `openedInWindow={doubao:88}`
- **THEN** `pickHarnessForWindow` 返回 `"claude"`

#### Scenario: A2 豆包未满 → 仍是豆包（回归）

- **WHEN** `openedInWindow={doubao:10}`
- **THEN** 返回 `"doubao"`

#### Scenario: A3 无人可换 → 返回 primary（诚实拒派）

- **WHEN** `doubao:95` 且 `claude:30` 且 claude 声明有限上限 20（也满）
- **THEN** 返回 `"doubao"`；claude 为 `"unlimited"` 时返回 `"claude"`

### Requirement: pull 槽位每条 lane 现算本轮 harness

`scripts/tide-slot-worker.mjs` SHALL 在派每条 lane 前用 `harness.json`（`FACET_HARNESS_CONFIG` 优先）与
`session_budget` 近 3600000ms 的 `GROUP BY agent` 计数调用 `pickHarnessForWindow` 决定 `--harness`；
`FACET_HARNESS` 显式覆盖 MUST 仍为最高优先级；读不到配置或计数失败时 MUST 回退 `primaryHarness(priority)`。

#### Scenario: A4 夹具槽位窗满选 claude；显式覆盖优先

- **WHEN** 临时 `harness.json`（doubao 90 / claude unlimited）+ 临时台账 session_budget 近 1h doubao 90 行
- **THEN** `harnessForSpawn()` 返回 `"claude"`；设 `FACET_HARNESS=claude2` 时返回 `"claude2"`