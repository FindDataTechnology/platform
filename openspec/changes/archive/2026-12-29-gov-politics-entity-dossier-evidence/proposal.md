---
lane: fix
stories:
  - us-gov-entity-dossier
---

# Change: gov-politics-entity-dossier-evidence

## Why

`us-gov-entity-dossier`（实体档案经同一工具面取用）在蓝图里只有 `market-catalog.json:297-305` 的合同描述与 `web/public/domains.json:1853-1863` 的 solves 散文：`virtual/zhengxin` 的 `entity_dossier` 工具名、判断信封（含「我可能错在哪、什么会推翻它」）与「不给行动建议」约定都没有可核对的字段形状，仓内也没有带日期的真实调用回执。故事因此保持 `draft`，且没有 `links.changes` 与承载它的 change，Goal Loop 实时缺口扫描仍把它列为 gap。

本 change 补齐故事证据载体与契约形状判据：新增 `lib/entity-dossier.js` 读取并校验实体档案响应（身份/出处/出入关系边/判断信封/推翻条件/行动建议守卫），`scripts/test-gov-politics-stories.mjs` 以两条可复跑探针给出真实读数；样例 `test/fixtures/gov/zhengxin-entity-dossier.json` 显式标注为**合成契约形状**（`_fixture.not_a_receipt=true`），不是 `virtual/zhengxin` 实时回执，因此故事仍不可判过，`status` 保持 `draft`，不手改 `verified`。

## Stories

- `us-gov-entity-dossier` — 实体档案经同一工具面取用：按人物取返回带出处的谱系与档案，判断携带完整信封（结论/依据链/置信度/我可能错在哪/什么会推翻它）且不给行动建议；追问「什么会推翻这条判断」时信封内给出明确可检验的推翻条件。

## What Changes

- 新增 `lib/entity-dossier.js`（实体档案契约形状读取器：`readEntityDossier` 规范化身份、解析状态、覆盖状态、出处、出入关系边与条数核对、沿用 `expandDossierTimeline` 展平事件时间线、fail-closed 校验判断信封、`findActionAdvice` 检测行动建议；`askWhatWouldOverturn` 只从信封取可检验推翻条件）与 `lib/entity-dossier.test.mjs`（10 条单测，含缺失/非法字段、模糊或缺失推翻条件、运输包装与 `judgment.layers` 形态等负例）。
- 新增合成契约样例 `test/fixtures/gov/zhengxin-entity-dossier.json`，显式声明 `_fixture.kind=synthetic-contract-shape`、`_fixture.not_a_receipt=true` 并记录建模依据（`market-catalog.json` fd-zhengxin 合同描述与 `entity_dossier` 响应形状）；不冒充实时回执。
- 在 `scripts/test-gov-politics-stories.mjs` 新增 `us-gov-entity-dossier.acc-gov-9` 与 `us-gov-entity-dossier.acc-gov-10` 两条场景判据，并在输出中注明「合成契约样例，非 virtual/zhengxin 实时回执」。
- 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 7，已含 `us-gov-dossier-timeline` 的 `links.changes` 与 history v7）为底，在 `us-gov-entity-dossier` 故事上登记 `links.changes: [gov-politics-entity-dossier-evidence]`（附实现指针注释），不改 `version`/`history`（避免与并行包在同一区域冲突；三向合并预演对 origin/main 与集成分支均无冲突）；故事正文、acceptance 文本与 `status: draft` 均不改。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-gov-9` / `acc-gov-10` 绑定到 `scripts/test-gov-politics-stories.mjs` 的可复跑命令。
- 新增 `specs/gov-politics-entity-dossier-evidence/spec.md` 规格增量，锁住契约形状判据、可检验推翻条件与「合成样例不构成实时回执」的证据边界。

## Non-goals

- 不接 `virtual/zhengxin` 线上 MCP 面、不伪造带日期的 `entity_dossier` 调用回执，不把 `us-gov-entity-dossier` 改成 `verified`；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `draft` 状态；
- 不改 `lib/entity-dossier-timeline.js` 的既有时间线/冲突规则与既有场景判据；
- 不给政治立场结论或行动建议（合同禁区不变）。

## Impact

- 代码/测试：`lib/entity-dossier.js`、`lib/entity-dossier.test.mjs`、`test/fixtures/gov/zhengxin-entity-dossier.json`、`scripts/test-gov-politics-stories.mjs`。
- 文档：`product-blueprints/gov-politics.yaml`、`openspec/changes/gov-politics-entity-dossier-evidence/*`、`docs/tide/sprints/sprint-20261229-000715/pkt-062-change-summary/instance.json`。
- 无新增运行时依赖；仅在仓内以 node:test 与 CLI 探针执行。