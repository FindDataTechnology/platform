# yizuo-usage-settleable-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-usage-settleable`（用量按角色与周期可结算出账单读数）两条验收场景的证据口径：
团队已产生若干回合时，按角色+周期请求用量汇总返回该角色在该周期内的 usage 合计与明细入口，且合计
等于明细之和（A1）；周期内无任何回合时，请求用量汇总返回零值并注明「无记录」，不报错也不给出非零数
（A2）。证据以真实 express loopback 路由 + 真实 SQLite fleet DB + 真实 turn-event 落库与
`member_turn_daily` 日汇总的 `scripts/test-fleet-usage-settlement.mjs` 及 `scripts/test-yizuo-stories.mjs`
的 A1/A2 场景探针为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-usage-settleable 的验收以真实用量结算路由与真实回合日汇总为证据源

yizuo 蓝图的 `us-yz-usage-settleable` SHALL 以 `GET /api/fleets/:id/usage`（含 `/usage/summary`、
`/usage/settlement` 别名与 `/usage/details` 明细视图；真实 express loopback 路由）和真实
`appendTurnEvent` 落库累加的 `member_turn_daily` 日汇总为证据对象。接口未返回该角色在该周期内的
`total` 与可解析的明细入口，`total` 与 `details` 逐字段之和对不上，或空周期未返回零值与「无记录」
而报错/给出非零数时，MUST 具名报红（逐条断言见下列 Scenario）。

#### Scenario: 按角色与周期汇总返回合计与明细入口，合计等于明细之和

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-usage-settleable --scenario A1`
- **THEN** 退出 0：经真实 `appendTurnEvent` 写入若干回合（`member_turn_events` 经生产代码累加到
  `member_turn_daily`：分析师在 `2026-12-20` 两个模型各一条 → 2 条日汇总行，另含 `2026-12-21`
  未计价回合、`2026-11-30` 区间外回合与写手 `2026-12-20` 回合），
  `GET /api/fleets/f_usage/usage?role=m_analyst&period=2026-12-20` 返回 200、`schema:
  "fleet-usage-settlement/v1"`、`role.id === "m_analyst"` / `role.ref === "analyst"` /
  `role.known === true`、`period.fromDay === toDay === "2026-12-20"`（UTC、日粒度）、`empty: false`、
  `note: null`、`recordCount: 2`、`details.length === 2`；`total` 满足 `turns=2`、`okTurns=1`、
  `failedTurns=1`、`skippedTurns=0`、`inputTokens=150`、`outputTokens=60`、`cachedInputTokens=30`、
  `cacheWriteTokens=5`、`reasoningTokens=2`、`billedInputTokens=185`、`totalTokens=245`、`pricedTurns=2`、
  `costUsd≈0.048`，且 13 个合计字段逐项 `total[f] === Σ details[f]`；明细入口
  `detailEntry.url === detailUrl` 可解析（200、`detailView: true`、`details` 与 `total` 与汇总逐项
  相等）；按 ref（`analyst`）与 title（`分析师`）解析落到同一岗位且合计相同；整月
  （`period=2026-12`：3 条明细、`turns=3`、`inputTokens=220`、`outputTokens=90`、`pricedTurns=2`
  且未计价回合不补价）与显式 `from`/`to` 一致；`2026-11` 读长期日汇总（`turns=1`、`inputTokens=999`、
  `pricedTurns=0`、`costUsd=0`）；团队聚合（无 role）含两岗 3 条明细且合计等于明细之和；别名
  `/usage/settlement` 合计相同；他人 workspace 403、不存在 404、非法周期 400 `invalid_period`。

#### Scenario: 周期内无回合返回零值并注明「无记录」

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-usage-settleable --scenario A2`
- **THEN** 退出 0：对周期内无回合的三种请求（有回合的写手在无回合日
  `GET /api/fleets/f_usage/usage?role=m_writer&period=2026-12-21`、分析师在无回合年
  `GET /api/fleets/f_usage/usage?role=analyst&period=2025-01-01`、不存在的岗位
  `GET /api/fleets/f_usage/usage?role=ghost&period=2026-12-20`）均返回 HTTP 200、`ok: true`、
  `empty: true`、`status: "no_records"`、`note: "无记录"`、`recordCount: 0`、`details: []`，13 个
  合计字段全部严格为 0（无任何非零数），`detailUrl` / `detailEntry` 仍可导航；
  `GET /api/fleets/f_usage/usage/details?role=m_writer&from=2026-12-21&to=2026-12-21` 返回
  200、`empty: true`、`note: "无记录"`。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-usage-settleable-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的 `us-yz-usage-settleable`
  的 `links.changes` 含 `yizuo-usage-settleable-evidence`，且 status 仍为 draft（不手改 verified）。