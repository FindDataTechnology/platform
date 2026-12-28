# investment-research-caliber-diff-evidence Specification

## Purpose

investment-research 蓝图 `us-inv-caliber-diff`（同一指标两口径差异可直接对比）的验收证据契约：以 `lib/investment-caliber-diff.js`（口径读数登记 / 并排对比 / 差值计算 / 缺报判定）、`server/routes/investment-caliber-diff.js`（REST `/api/investment-research/caliber-readings` 与 `/api/investment-research/caliber-diff`，`server.js` 已注册）为证据对象，经 `scripts/test-investment-research-stories.mjs` 的 `us-inv-caliber-diff.acc-inv-cd-1` / `.acc-inv-cd-2` 两条判据在真实 loopback HTTP 上复跑：两口径都有读数时 MUST 返回两口径数值与差值，各自带出处与时点；某口径缺数据时 MUST 明示「该口径缺报」且 MUST NOT 以零值参与对比；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 同一指标两口径并排对比返回两口径数值、差值与各自出处和时点
`us-inv-caliber-diff` SHALL 以 `lib/investment-caliber-diff.js`（`createCaliberDiffService` 的 `record` / `compare` 与纯函数 `compareCaliberReadings`）与 `scripts/test-investment-research-stories.mjs` 的 `us-inv-caliber-diff.acc-inv-cd-1` 判据为证据对象：经真实 loopback HTTP 登记同一指标的对账/快报读数后请求并排对比时，响应 MUST 返回两条 `status=present` 的口径条目，各自带有限数值 `value`、非空出处 `source` 与时点 `as_of`，并带 `delta`（左口径数值 − 右口径数值）与 `delta_definition`；缺任一字段或差值算错的响应 MUST 被判据判红。

#### Scenario: 真实 loopback HTTP 登记对账/快报读数后并排对比返回 12.5 vs 12.1、差值 0.4 与各自出处/时点
- **GIVEN** 经 `POST /api/investment-research/caliber-readings` 登记指标 `000001_close` 的对账口径 12.5（`source=fd-daas-mcp · alerts_get_series_latest`、`as_of=2026-12-27`）与快报口径 12.1（`source=投研快报 · 每日盘后`、`as_of=2026-12-28T08:30:00+08:00`），评估时刻固定为 2026-12-29T03:00:00.000Z
- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-caliber-diff --scenario acc-inv-cd-1`（内部经真实 loopback HTTP 调 `GET` / `POST /api/investment-research/caliber-diff`）
- **THEN** 退出 0 并输出 `pass us-inv-caliber-diff.acc-inv-cd-1`：响应 `ok=true`、`schema=investment-caliber-diff/1`、`comparable=true`、`delta_definition=对账 − 快报`、`delta=0.4`、`delta_abs=0.4`；`calibers[0]` 为对账（`side=left`、`caliber=reconcile`、`label=对账`、`status=present`、`value=12.5`、`source=fd-daas-mcp · alerts_get_series_latest`、`as_of=2026-12-27`），`calibers[1]` 为快报（`side=right`、`caliber=flash`、`label=快报`、`status=present`、`value=12.1`、`source=投研快报 · 每日盘后`、`as_of=2026-12-28T08:30:00+08:00`）；`POST` 对比与 `GET` 同口径一致；指定 `calibers=快报,对账` 时 `delta=-0.4`、`delta_definition=快报 − 对账`；负例（抹掉对账出处 / 抹掉快报时点 / 改错差值 / 清掉快报数值 / `comparable` 改 false）同一判据均判红

### Requirement: 某口径缺数据时明示「该口径缺报」且不以零值参与对比
`us-inv-caliber-diff` SHALL 以 `lib/investment-caliber-diff.js` 的缺报分支与 `scripts/test-investment-research-stories.mjs` 的 `us-inv-caliber-diff.acc-inv-cd-2` 为证据对象：某口径无读数时，对比响应 MUST 明示「该口径缺报」（该口径 `status=missing`、`value/source/as_of=null`、`message=「该口径缺报」`），MUST 设 `comparable=false` 且 `delta/delta_abs/delta_pct=null`，MUST NOT 以零值参与对比；真实 0 读数 MUST 仍可比。把缺报写成 0 或算出差值的响应 MUST 判红。

#### Scenario: 只登记对账口径时对比明示快报缺报、差值为 null；反向缺报与双缺报同样明示；真实 0 仍可比
- **GIVEN** 指标 `000001_close` 只登记了对账口径 12.5（快报口径无读数）；另有只登记快报口径 8.8 的 `000001_ma10`、未登记任何读数的「未登记指标」、以及两口径都有读数（对账 0、快报 1.5）的 `000300_close`
- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-caliber-diff --scenario acc-inv-cd-2`（内部经真实 loopback HTTP 调 `GET` / `POST /api/investment-research/caliber-diff`）
- **THEN** 退出 0 并输出 `pass us-inv-caliber-diff.acc-inv-cd-2`：`000001_close` 对比响应 200、`comparable=false`、`delta=null`、`delta_abs=null`、`delta_pct=null`，快报口径 `status=missing`、`present=false`、`missing=true`、`value=null`、`source=null`、`as_of=null`、`message=「该口径缺报」`，`missing_calibers=["flash"]`，`missing_message` 含「该口径缺报」与「不以零值参与对比」，`summary` 含「快报：该口径缺报」与「差值不计算」，有数据的对账口径保留 12.5 及其出处/时点；响应不含缺报口径 `value:0`，也不含 `-12.5` / `12.5` 等把缺报当零算出的差值；`000001_ma10` 反向明示对账缺报且快报 8.8 保留；「未登记指标」两口径逐条明示「该口径缺报」且 `delta=null`；`000300_close` 真实 0 读数 `comparable=true`、`calibers[0].status=present`、`value=0`、`delta=-1.5`；负例（缺报值写成 0 / 缺报标成 present / 抹掉缺报文案 / `delta` 算出 0 或 12.5 / `comparable` 改 true / 缺报口径从 calibers 消失）同一判据均判红

### Requirement: us-inv-caliber-diff 场景声明与蓝图双侧登记
`investment-research-caliber-diff-evidence` SHALL 在 `acceptance.yaml` 声明 `us-inv-caliber-diff` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-inv-caliber-diff 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-caliber-diff-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-inv-caliber-diff.acc-inv-cd-1`、`us-inv-caliber-diff.acc-inv-cd-2`）valid；`product-blueprints/investment-research.yaml` 的 `us-inv-caliber-diff` 的 `links.changes` 含 `investment-research-caliber-diff-evidence`，且 `status` 仍为 draft