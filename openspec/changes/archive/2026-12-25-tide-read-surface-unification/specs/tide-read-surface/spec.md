# tide-read-surface delta

## ADDED Requirements

### Requirement: 默认读面与泵读同一本活台账

`lib/tide-pg-url.js::pgUrl()` 在真实进程（`env === process.env`）没有 PG 配置时 MUST 回退读
`~/.facet/tide-pg.env`（`TIDE_PG_ENV_FILE` 可覆盖，`KEY=VALUE` 行）；env 里的显式值 MUST 压过文件。
显式 env 对象（测试夹具）与临时台账（`TIDE_DB`/`PLATFORM_DATA_DIR` 指向临时路径）MUST NOT 读该文件，仍走 sqlite。

#### Scenario: 交互 shell 不带 env 也读到当天波次

- **WHEN** 终端没有导出 `TIDE_PG_*`，`~/.facet/tide-pg.env` 存在且指向 tide 库，运行 `node scripts/tide.mjs status`
- **THEN** 首屏 `data:` 行为 `postgres <user>@<host>:<port>/<db>`，且当日波次（如 `add-facet-comm-center`）可见

#### Scenario: 临时台账不被文件拉回 PG

- **WHEN** 真实子进程带 `TIDE_DB=<tmp>/tide.db`，或进程内调用 `pgUrl(<env 对象>)`
- **THEN** `pgUrl()` 返回 null，仍走 sqlite

### Requirement: tide status 首屏标数据源

`tide status`（非 `--json`）MUST 在 `code:` 行之后输出 `data:` 行；落到 sqlite 快照时 MUST 标注
「sqlite 快照」并提示切活台账的方法。

#### Scenario: sqlite 快照可见

- **WHEN** 无 PG env 且无配置文件
- **THEN** `data:` 行以 `sqlite 快照` 开头并带提示

### Requirement: gate 批量读不把大 detail 整包搬过 pg-sync 帧

`listTaskEventsAcrossTasks(taskIds, { slimGateDetail: true })` MUST 只保留 `detail.verdict` 与 `detail.checks`
（acceptance 的 evidence 整条保留；其余 check 只留 `id/status/reason`）；PG 上 MUST 在 SQL 内用 jsonb 投影；
`gatesFromLedger` MUST 用该瘦身读面。

#### Scenario: 133MB gate 事件不再撞 64MB 帧

- **WHEN** 台账里 `task.gate*` 事件 detail 合计 133MB（`file-whitelist.evidence.outside` 一项 120.6MB），运行 `gatesFromLedger`
- **THEN** 返回 `ok:true`（修复前：`pg-sync response too large: 136002979` → `gateSource unavailable`）

#### Scenario: 默认读面不回归

- **WHEN** 不传 `slimGateDetail` 调 `listTaskEventsAcrossTasks`
- **THEN** 返回的 `detail` 与逐任务 `listTaskEvents` 同口径（原样不裁剪）