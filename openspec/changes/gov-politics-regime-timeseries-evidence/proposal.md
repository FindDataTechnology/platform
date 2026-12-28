---
lane: fix
stories:
  - us-gov-regime-indicators
---

# Change: gov-politics-regime-timeseries-evidence

## Why

`us-gov-regime-indicators`（政体指标经同一工具面取用）在蓝图里只有 `market-catalog.json:393-405` 的
`fd-zhengxin-reference` 合同描述（「政体指标时序（V-Dem v2x_* 聚合指数，国家×年，附口径与
provenance）……全只读；空结果必带 reason」）与 `web/public/domains.json` gov-politics 的 solves 散文
（`virtual/zhengxin` 暴露 `regime_timeseries` 等工具）以及 `market-annotations.json:15162` 的工具注解；
仓内既没有承载该故事的 change，也没有可复跑的字段形状判据，蓝图 `acc-gov-7` / `acc-gov-8` 明确
写明「在拿到回执前不可判过」。故事保持 `draft`，Goal Loop 实时缺口扫描仍把它列为 gap
（`linked changes: (none)`、`acceptance` 2 条无载体）。

本 change 补齐故事证据载体与契约形状判据：新增 `lib/regime-timeseries.js` 读取并校验
`regime_timeseries` 响应（国家×年 `v2x_*` 指标行逐条带口径 `indicator_note` 与 provenance
`source` + `snapshot_version`；按国家×指标分序列并按年升序；空结果必须带 `reason`；缺口径 / 缺
provenance / 非 `v2x_*` / 缺数值 / 空无 reason 一律 fail-closed 且不编造字段），以及
`readSharedToolFaceSession` 校验同一次会话内 `stream_health` 与 `regime_timeseries` 出自同一
`gateway_mcp` 网关面且该面已登记在 `domains.json` faces（`virtual/zhengxin`，`verified_at`
`2026-11-30`）、调用顺序为先 `stream_health` 后 `regime_timeseries`；
`scripts/test-gov-politics-stories.mjs` 以两条可复跑探针给出真实读数；样例
`test/fixtures/gov/zhengxin-regime-timeseries.json` 显式标注为**合成契约形状**
（`_fixture.not_a_receipt=true`），不是 `virtual/zhengxin` / `fd-zhengxin-reference` 的带日期实时
回执，因此故事仍不可判过，`status` 保持 `draft`，不手改 `verified`。

## Stories

- `us-gov-regime-indicators` — 政体指标经同一工具面取用（r-domain-researcher / gov-politics）：
  经 `virtual/zhengxin`（或 `fd-zhengxin-reference`）MCP 面调 `regime_timeseries`，返回国家×年的
  `v2x_*` 聚合指数序列，逐结果带口径与 provenance，空结果带 reason；同一次会话里先取
  `stream_health` 再取政体指标，两类结果出自同一 MCP 网关面。

## What Changes

- 新增 `lib/regime-timeseries.js`：`readRegimeTimeseries` 解包 MCP `content` / `structuredContent` /
  嵌套包装，规范化 `query`（国家、年份、指标）、`rows[]`（国家×年×`v2x_*`、数值、逐行口径
  `indicator_note` 与 provenance `source` + `snapshot_version`）、`series[]`（按国家×指标分组并按年
  升序）、计数声明核对；缺口径记 `caliber/indicator_note_missing`、缺 provenance 记
  `provenance/missing_*`、空无 reason 记 `empty/empty_without_reason`、非 `v2x_*` 记
  `row/indicator_not_v2x`、缺数值记 `row/value_missing`，失败项字段保持 `null` 不编造；
  `readSharedToolFaceSession` 校验同会话两类调用同一 `kind=gateway_mcp` + URL（规范化去尾部斜杠）
  的 MCP 面、已登记在 `domains.json` faces 且带 `verified_at` 日期、调用顺序先 `stream_health`
  后 `regime_timeseries`，换面 / 未登记 / 面类型不符 / 顺序反 / 缺调用均 fail-closed。
- 新增 `lib/regime-timeseries.test.mjs`（10 条单测：合成样例标记、国家×年 `v2x_*` 逐行口径与
  provenance、MCP 包装与分组序列形状、缺口径 fail-closed、缺 provenance fail-closed、空结果
  reason 规则、非 `v2x_*` / 缺数值 / 重复行 / 计数不符、同面会话通过、换面 / 未登记 / 类型不符 /
  顺序反 fail-closed、URL 与工具名规范化）。
- 新增合成契约样例 `test/fixtures/gov/zhengxin-regime-timeseries.json`，显式声明
  `_fixture.kind=synthetic-contract-shape`、`_fixture.not_a_receipt=true` 并记录建模依据
  （`market-catalog.json` fd-zhengxin-reference 合同描述、`market-annotations.json`
  regime_timeseries 工具注解、`domains.json` gov-politics faces 登记）；不冒充实时回执。
- 在 `scripts/test-gov-politics-stories.mjs` 新增 `us-gov-regime-indicators.acc-gov-7` 与
  `acc-gov-8` 两条场景判据及 `GOV_STORIES_REGIME_FILE` 变异入口，并在输出中注明
  「合成契约样例，非 virtual/zhengxin 实时回执」。
- 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 8）为底，在
  `us-gov-regime-indicators` 故事上登记 `links.changes: [gov-politics-regime-timeseries-evidence]`
  （附实现指针注释），version 8→9 并追加 history 9；故事正文、acceptance 文本与 `status: draft`
  均不改。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-gov-7` /
  `acc-gov-8` 绑定到 `scripts/test-gov-politics-stories.mjs` 的可复跑命令。
- 新增 `specs/gov-politics-regime-timeseries-evidence/spec.md` 规格增量，锁住国家×年 `v2x_*`
  逐行口径与 provenance、空结果 reason、同会话同 `gateway_mcp` 面调用顺序，以及「合成样例不构成
  实时回执、故事保持 draft」的证据边界。

## Non-goals

- 不接 `virtual/zhengxin` / `fd-zhengxin-reference` 线上 MCP 面、不伪造带日期的政体指标调用
  回执，不把 `us-gov-regime-indicators` 改成 `verified`；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `draft` 状态；
- 不改既有信息流 / 告警路由 / 实体档案 / 政策作用面场景判据与实现；
- 不新增 `server.js` / RBAC 路由面（避开上次落地与最新 main 冲突的
  `lib/rbac-host-routes.js`、`rbac/services/facet-host.json`、`server.js`）。

## Impact

- 代码/测试：`lib/regime-timeseries.js`、`lib/regime-timeseries.test.mjs`、
  `test/fixtures/gov/zhengxin-regime-timeseries.json`、`scripts/test-gov-politics-stories.mjs`。
- 文档：`product-blueprints/gov-politics.yaml`、`openspec/changes/gov-politics-regime-timeseries-evidence/*`、
  `docs/tide/sprints/sprint-20261229-000715/pkt-104-change-summary/instance.json`。
- 无新增运行时依赖；仅在仓内以 node:test 与 CLI 探针执行。