---
lane: fix
stories:
  - us-gov-policy-scope-citation
---

# Change: gov-politics-policy-scope-citation-evidence

## Why

`us-gov-policy-scope-citation`（政策文件作用面解读逐条带原文出处）在蓝图里只有 `market-catalog.json:297-305` 的合同描述：政心政策文件作用面解读工具「判断带完整信封（含我可能错在哪、什么会推翻它），不裁定利害、不给行动建议」。仓内既没有承载该故事的 change，也没有可复跑的字段形状判据；故事保持 `draft`，Goal Loop 实时缺口扫描仍把它列为 gap（`linked changes: (none)`、`acceptance` 2 条无载体）。

本 change 补齐故事证据载体与契约形状判据：新增 `lib/policy-scope-citation.js` 读取并校验政策文件作用面解读响应（逐条原文条款锚点 条/款/段 + 原文引用 + 解读 + 出处 ref；冲突条款并排保留两侧原文与解读不静默择一；判断信封 fail-closed 校验与可检验推翻条件；行动建议守卫；无原文/无锚点时显式返回缺口与 reason 不编造），`scripts/test-gov-politics-stories.mjs` 以两条可复跑探针给出真实读数；样例 `test/fixtures/gov/zhengxin-policy-scope.json` 显式标注为**合成契约形状**（`_fixture.not_a_receipt=true`），不是 `virtual/zhengxin` 实时回执，因此故事仍不可判过，`status` 保持 `draft`，不手改 `verified`。

## Stories

- `us-gov-policy-scope-citation` — 政策文件作用面解读逐条带原文出处（r-domain-researcher / r-gov-analyst）：对一份政策文件询问作用对象与生效期限时，逐条给出锚到原文条款（条/款/段）的解读，判断附「我可能错在哪、什么会推翻它」信封且不给行动建议；冲突条款并排呈现两条原文与各自解读，不静默择一；无原文可引时显式返回缺口与 reason，不编造条款出处。

## What Changes

- 新增 `lib/policy-scope-citation.js`：`readPolicyScope` 规范化 `document` / `provenance` / `readings[]`（`normalizeClauseAnchor` 解析条/款/段锚点，逐条校验 `quote` / `interpretation` / `ref`，缺项记 `stage: "citation"` gap 且不编造字段）/ `conflicts[]`（并排保留两侧原文与解读，`resolved=false`、`silent_choice=false`，单侧或缺侧显式标 `incomplete`）/ 判断信封（`conclusion`、带 `ref` 的 `evidence[]`、闭集 `confidence`、`may_be_wrong`、`would_overturn` 且推翻条件按「触发+可观察谓词+具体锚点」校验可检验性）；`findActionAdvice` + 建议字段扫描拦截行动建议；`askPolicyScope` 仅从规范化 readings/conflicts 回答作用对象与生效期限，无对应解读时返回 `no_reading_for_topic` 缺口。
- 新增 `lib/policy-scope-citation.test.mjs`（12 条单测：完整读取、问答与并排冲突、题目识别、锚点解析、缺原文/锚点不编造、全文无原文透传缺口、冲突组单侧/缺侧缺口、信封 fail-closed、行动建议守卫、ref 仅在原文+锚点存在时派生、MCP 包装与字符串解包）。
- 新增合成契约样例 `test/fixtures/gov/zhengxin-policy-scope.json`，显式声明 `_fixture.kind=synthetic-contract-shape`、`_fixture.not_a_receipt=true` 并记录建模依据（`market-catalog.json` fd-zhengxin 合同描述与验收目标行为）；不冒充实时回执。
- 在 `scripts/test-gov-politics-stories.mjs` 新增 `us-gov-policy-scope-citation.acc-gov-scope-1` 与 `acc-gov-scope-2` 两条场景判据及 `GOV_STORIES_POLICY_SCOPE_FILE` 变异入口，并在输出中注明「合成契约样例，非 virtual/zhengxin 实时回执」。
- 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 7）为底，在 `us-gov-policy-scope-citation` 故事上登记 `links.changes: [gov-politics-policy-scope-citation-evidence]`（附实现指针注释），version 7→8 并追加 history v8；故事正文、acceptance 文本与 `status: draft` 均不改。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-gov-scope-1` / `acc-gov-scope-2` 绑定到 `scripts/test-gov-politics-stories.mjs` 的可复跑命令。
- 新增 `specs/gov-politics-policy-scope-citation-evidence/spec.md` 规格增量，锁住条款级锚点、冲突并排不择一、无原文显式缺口、判断信封与可检验推翻条件、行动建议守卫，以及「合成样例不构成实时回执、故事保持 draft」的证据边界。

## Non-goals

- 不接 `virtual/zhengxin` 线上 MCP 面、不伪造带日期的政策文件作用面调用回执，不把 `us-gov-policy-scope-citation` 改成 `verified`；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `draft` 状态；
- 不改既有实体档案 / 时间线 / 告警路由 / 信息流场景判据与实现；
- 不裁定利害、不给行动建议（合同禁区不变），不新增 `server.js` / RBAC 路由面。

## Impact

- 代码/测试：`lib/policy-scope-citation.js`、`lib/policy-scope-citation.test.mjs`、`test/fixtures/gov/zhengxin-policy-scope.json`、`scripts/test-gov-politics-stories.mjs`。
- 文档：`product-blueprints/gov-politics.yaml`、`openspec/changes/gov-politics-policy-scope-citation-evidence/*`、`docs/tide/sprints/sprint-20261229-000715/pkt-091-change-summary/instance.json`。
- 无新增运行时依赖；仅在仓内以 node:test 与 CLI 探针执行。