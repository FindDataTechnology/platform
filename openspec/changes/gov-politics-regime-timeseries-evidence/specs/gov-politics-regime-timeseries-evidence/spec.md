# Delta for gov-politics-regime-timeseries-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-regime-indicators`（政体指标经同一工具面取用）的两条验收场景口径与可复跑证据边界：以本仓契约形状读取器 `lib/regime-timeseries.js` 校验 `fd-zhengxin-reference` / `virtual/zhengxin` 的 `regime_timeseries` 合同所约定的国家×年 `v2x_*` 指标序列、逐结果口径与 provenance、空结果 reason，以及同会话同 `gateway_mcp` 网关面（`domains.json` faces 登记 `virtual/zhengxin`）先 `stream_health` 后 `regime_timeseries` 的调用关系；用合成契约样例（显式标注 `not_a_receipt`）跑通探针；不伪造 `virtual/zhengxin` 实时调用回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 政体指标时序返回国家×年 v2x_* 序列且逐结果带口径与 provenance

`readRegimeTimeseries` SHALL 把 `regime_timeseries` 响应（含 MCP 包装）规范化为国家×年 `v2x_*` 指标行与按国家×指标分组的年升序序列；每条 MUST 带 `indicator`（`^v2x_`）、`country`、整数 `year`、数值 `value`、口径 `indicator_note` 与 provenance（`source`+`snapshot_version`），缺失记具名 gap 且字段保持 `null`，不编造；缺口径记 `caliber/indicator_note_missing`、缺 provenance 记 `provenance`；重复行与计数不符显式记 gap；空结果 MUST 带 `reason`，空无 reason 记 `empty/empty_without_reason` 并 fail-closed。

#### Scenario: 国家×年 v2x_* 指标逐行带口径与 provenance（acc-gov-7）

- **GIVEN** 合成契约样例 `test/fixtures/gov/zhengxin-regime-timeseries.json`（`_fixture.not_a_receipt=true`）与 `market-catalog.json` 的 fd-zhengxin-reference 合同描述、`market-annotations.json` 的 `regime_timeseries` 工具注解
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-regime-indicators --scenario acc-gov-7`
- **THEN** 退出 0；`readRegimeTimeseries` 返回 ≥4 行国家×年 `v2x_*` 指标与 ≥2 条按年升序序列，每行带非空口径与完整 provenance；删除任一指标口径、删除 provenance、空结果无 reason、非 `v2x_*` 指标、缺数值等负例均 fail-closed 且不编造字段

### Requirement: 同一次会话先取 stream_health 再取政体指标，两类结果出自同一 MCP 网关面

`readSharedToolFaceSession` SHALL 校验同一次会话内 `stream_health` 与 `regime_timeseries` 调用（工具名规范化）来自同一 `kind="gateway_mcp"` 且规范化 URL 一致的 MCP 面；该面 MUST 已登记在 `domains.json` gov-politics faces（`virtual/zhengxin`，`verified_at=2026-11-30`）并带日期；调用顺序 MUST 为先 `stream_health` 后 `regime_timeseries`；换面（`face_mismatch`）、未登记（`face_not_registered`）、类型不符（`face_kind_not_gateway_mcp`）、顺序反（`call_order_not_stream_first`）、缺调用均 MUST fail-closed。

#### Scenario: 同一 gateway_mcp 面按序取两类结果（acc-gov-8）

- **GIVEN** `domains.json` gov-politics faces 的 `gateway_mcp virtual/zhengxin` 登记与合成样例的 `shared_face_session`（`_fixture.not_a_receipt=true`）
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-regime-indicators --scenario acc-gov-8`
- **THEN** 退出 0；`same_face=true`、`face.kind="gateway_mcp"`、`face.registered=true`、`face.url_normalized="https://mcp.finddatatech.cloud/virtual/zhengxin"`、`order_ok=true` 且 `order=["stream_health","regime_timeseries"]`；`stream_health` 有 ≥1 源有效结果、`regime_timeseries` 有 ≥1 行有效指标且逐行带口径与完整 provenance；将任一类调用换到其他面、置于未登记面或反转调用顺序时 MUST fail-closed

### Requirement: 故事场景判据以可复跑探针为证据，合成样例不构成实时回执

`us-gov-regime-indicators` 的两条场景判据 SHALL 由 `node scripts/test-gov-politics-stories.mjs --story us-gov-regime-indicators --scenario acc-gov-7|acc-gov-8` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`GOV_STORIES_REGIME_FILE` 指向变异副本时判据 MUST 具名报红。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-regime-timeseries-evidence` 并检视 `product-blueprints/gov-politics.yaml`
- **THEN** 2 条场景声明 valid；`us-gov-regime-indicators` 的 `links.changes` 含 `gov-politics-regime-timeseries-evidence`；样例 `_fixture.not_a_receipt=true` 且故事状态仍为 `draft`（不把合成样例当实时回执标 verified）