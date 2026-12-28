# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/regime-timeseries.js` 与 `lib/regime-timeseries.test.mjs`：政体指标时序契约形状读取器（国家×年 `v2x_*` 逐行口径与 provenance、按国家×指标分序列并按年升序、空结果 reason、缺口径/缺 provenance/非 `v2x_*`/缺数值 fail-closed 不编造）与同工具面会话校验器（同 `gateway_mcp` 面已登记 faces、先 `stream_health` 后 `regime_timeseries`），10 条单测
- [x] 1.2 新增合成契约样例 `test/fixtures/gov/zhengxin-regime-timeseries.json`（显式 `_fixture.not_a_receipt=true`，非 virtual/zhengxin 实时回执）与 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-regime-indicators.acc-gov-7` / `acc-gov-8` 场景判据
- [x] 1.3 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 8）为底，为 `us-gov-regime-indicators` 登记 `links.changes: [gov-politics-regime-timeseries-evidence]` 与指针注释，version 8→9 并追加 history 9（不改故事正文、acceptance 文本与 draft 状态）
- [x] 1.4 新增 `acceptance.yaml` 与 `specs/gov-politics-regime-timeseries-evidence/spec.md`，以真实可跑命令声明覆盖 `acc-gov-7` / `acc-gov-8`，并锁住「合成样例不构成实时回执、故事保持 draft」的证据边界

## 2. 验证

- [x] 2.1 复跑 `node --test lib/regime-timeseries.test.mjs`（10/10 pass）
- [x] 2.2 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-regime-indicators --scenario acc-gov-7` 与 `--scenario acc-gov-8`，两条均 `pass`；并用变异样例证明判据会红（fail-closed）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs gov-politics-regime-timeseries-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml`、`openspec validate gov-politics-regime-timeseries-evidence --strict` 与 `node scripts/openspec-ensure-purpose.mjs --root . --change gov-politics-regime-timeseries-evidence`

## Workflow follow-up

- 归档时合并 `specs/gov-politics-regime-timeseries-evidence/spec.md` 到 `openspec/specs/gov-politics-regime-timeseries-evidence/spec.md`，并确认 Goal Loop 扫描不再以 `no-carrier` 报 `us-gov-regime-indicators` 故事缺口。
- 后续拿到 `virtual/zhengxin` / `fd-zhengxin-reference` `regime_timeseries` 与 `stream_health` 同会话带日期的真实调用回执后，再评估是否把 `us-gov-regime-indicators` 升为 `verified`；当前不手改。