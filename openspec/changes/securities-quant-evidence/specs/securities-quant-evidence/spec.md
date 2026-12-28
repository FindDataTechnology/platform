# Delta for securities-quant-evidence

## Purpose

锁定 securities-trading 故事 `us-sec-quant-evidence`（量化工具带计算证据，结果可复核）的两条验收场景口径与可复跑证据边界：以仓内确定性量化计算口径器 `lib/securities-quant-evidence.js` 与 REST 面 `server/routes/securities-quant.js` 提供 `compute_sma`（及同族 `compute_ema`/`compute_rsi`）的 `value`/`params`/`warmup` 与六字段 `evidence`，用 `scripts/test-securities-trading-stories.mjs` 的 `acc-sec-5` / `acc-sec-6` 产出真实读数；不伪造 `fd-quant` 线上单工具带日期真实回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 调 compute_sma 返回指标序列、params/warmup 与六字段 evidence

确定性量化工具 SHALL 返回与输入等长的指标序列 `value`（前 `window-1` 位为 `null`，不以 0 填充）、实际生效参数 `params`、`warmup` 与 `evidence` 数组；每条 `evidence` MUST 是固定六字段 `evidence_id`/`label`/`value`/`unit`/`as_of`/`source`，`label` 写计算步骤（如 `value length`/`value first`/`value last`），`source` MUST 形如 `fd-quant:<tool>(<param>=<value>)` 回带参数，`evidence_id` MUST 单次响应内唯一。

#### Scenario: compute_sma 返回步骤与参数（acc-sec-5）

- **GIVEN** 调用者身份已注入（`user.email=quant@example.com`；`body.caller=spoof@evil.io` 不得覆盖），`market-catalog.json` 记 `fd-quant` 逐请求委托（:249-257）
- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-quant-evidence --scenario acc-sec-5`
- **THEN** 退出 0；`POST /api/securities-trading/quant/tools/compute_sma`（`dates` 5 期、`values=[10,20,30,40,50]`、`as_of=2026-01-05`、`window=3`）返回 `value=[null,null,20,30,40]`、`params.window=3`、`warmup.value=2`，`evidence` 3 条六字段且 `source=fd-quant:compute_sma(window=3)`、步骤读数 `value length=5 / value first=20 / value last=40`、`evidence_id` 唯一

### Requirement: 调用者身份只从注入请求上下文解析，越界数据点名拒绝

调用者身份 MUST 只从注入的请求上下文解析，入参 `caller` 声明无效；同输入两次调用 MUST 逐字段一致。`as_of` 必填且为 ISO 日期，晚于 `as_of` 的数据点 MUST 具名 `FUTURE_DATA` 拒绝且不产出 `value`；全空序列 MUST 输出 `value all_null` 步骤。

#### Scenario: 身份注入、确定性与越界拒绝

- **GIVEN** 同一 `compute_sma` 输入（`as_of=2026-01-05`、`window=3`）与请求上下文注入身份 `quant@example.com`，`body.caller=spoof@evil.io`
- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-quant-evidence --scenario acc-sec-5`
- **THEN** `caller` 为 `quant@example.com`（`body.caller` 无效）；同输入两次调用逐字段一致；`as_of=2026-01-03` 时 400 `FUTURE_DATA` 点名 `2026-01-04` 且响应无 `value`

### Requirement: 工具清单可读，工具计数两读原样带出且不裁决

工具清单端点 SHALL 可读并返回工具名 `tool_names` 与逐工具说明（`name`/`group`/`description`/`params`/`evidence_steps`/`evidence_semantics`）；`evidence_semantics.fields` MUST 为六字段并点明参数随 `source` 回带。工具计数冲突（`web/public/domains.json` 记 `tools=52`、`market-catalog.json` 记「58 commercial tools」）MUST 以 `catalog_readings` 原样带出两种读数，`conflict=true`、`adjudicated=false`，任何入口不得裁决单一计数。

#### Scenario: 核对工具计数时清单可读且不裁决冲突（acc-sec-6）

- **GIVEN** `fd-quant` 在册（`market-catalog.json:249-257`，virtual/quant MCP 网关 `web/public/domains.json:1686-1689`）；`web/public/domains.json` 的 `securities-trading` 条目 `tools=52`，`market-catalog.json` 的 `fd-quant` 描述含「58 commercial tools」
- **WHEN** 运行 `node scripts/test-securities-trading-stories.mjs --story us-sec-quant-evidence --scenario acc-sec-6`
- **THEN** 退出 0；`GET /api/securities-trading/quant/tools` 返回 200 与工具清单（含 `compute_sma`、`compute_ema`、`compute_rsi`），`compute_sma` 参数说明 `window.default=20`、`as_of.required=true`，`evidence_semantics.fields` 为六字段且 `source_example` 含 `fd-quant:compute_sma(window=20)`；`catalog_readings` 带出 `domains_json_tools=52` 与 `market_catalog_description="58 commercial tools"`，`conflict=true`、`adjudicated=false`

### Requirement: 故事场景判据以可复跑探针与单测为证据，仓内口径器不构成线上真实回执

`us-sec-quant-evidence` 的两条场景判据 SHALL 由 `node scripts/test-securities-trading-stories.mjs --story us-sec-quant-evidence --scenario acc-sec-5|acc-sec-6` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；库单测与路由测试 MUST 保持通过。仓内实现是确定性计算口径器，未接真实 `fd-quant` 线上服务、无单工具带日期的真实调用回执，故事 `status` MUST 保持 `draft`，不得据仓内口径器标成 `verified`。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs securities-quant-evidence` 并检视 `product-blueprints/securities-trading.yaml`
- **THEN** 2 条 dotted 场景声明 valid；`us-sec-quant-evidence` 的 `links.changes` 含 `securities-quant-evidence`；故事 `status` 仍为 `draft`（不手改 `verified`）
