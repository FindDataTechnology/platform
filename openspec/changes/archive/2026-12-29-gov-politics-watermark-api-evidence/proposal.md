---
lane: fix
stories:
  - us-gov-watermark-api
---

# Change: gov-politics-watermark-api-evidence

## Why

`us-gov-watermark-api`（水位可机读——按来源取当前水位与更新时间）是 `us-gov-stream-diff` 的上游：作为 AI agent，要按来源读取当前水位与最近更新时间（机读字段），增量抓取脚本不用解析页面。蓝图里该故事只有 `status: draft` 与两条验收场景，仓内既没有按来源读取水位的实现，也没有承载该故事的 change 与 `acceptance.yaml`，实时缺口扫描仍把它判成 gap（`linked changes: (none)`）。

本 change 补齐故事证据载体与契约形状判据：新增 `lib/gov-watermark-api.js` 按来源读取 `fd-info/stream_health` 契约形状（单行、`{sources:[...]}` / `{rows:[...]}` 快照、MCP `content`/`structuredContent` 包装均可解），有水位时返回当前水位值、对应条目 id 与更新时间（含可比较毫秒字段），从未成功抓取时明确返回 `state="no_watermark"` / `reason="never_succeeded"` / `watermark=null`（不返回 0 或空对象冒充）；残缺或非法水位 fail-closed。`scripts/test-gov-politics-stories.mjs` 以两条可复跑探针给出真实读数；样例 `test/fixtures/gov/watermark-api.json` 显式标注为**合成契约形状**（`_fixture.not_a_receipt=true`），不是 fd-info 实时调用回执，因此故事仍保持 `draft`，不手改 `verified`。

## Stories

- `us-gov-watermark-api` — 水位可机读——按来源取当前水位与更新时间（r-gov-analyst / r-ops-monitor，as_a: AI agent）：按来源读取当前水位值、对应条目 id 与最近更新时间（全部机读字段）；某来源从未成功抓取时明确返回「无水位」状态，不返回 0 或空对象冒充。

## What Changes

- 新增 `lib/gov-watermark-api.js`：`readSourceWatermark(rawInput, options)` 定位指定 `source` 的 `stream_health` 行并规范化输出。有水位（`watermark_published` + `watermark_item_id` + 更新时间，更新时间优先 `watermark_updated_at` 否则 `last_success_at`）时返回 `state="watermark"`、`has_watermark=true` 与 `watermark{published_at, published_ms, item_id, updated_at, updated_ms, last_success_at, lag_p95_seconds}`，并把同名字段平铺到结果顶层；无水位且从未成功（无 `last_success_at`）时返回 `state="no_watermark"` / `reason="never_succeeded"` / `watermark=null`；已成功但无水位（如 govcn）返回 `state="no_watermark"` / `reason="watermark_missing"` 并保留 `last_success_at`；缺来源、缺载荷、不可读载荷、未知来源、单行来源不匹配、残缺水位（缺条目 id / 缺更新时间 / 非法时间 / 零水位）均 fail-closed，返回具名 `gaps` 与 `watermark=null`，不编造字段。
- 新增 `lib/gov-watermark-api.test.mjs`（10 条单测：有水位来源机读输出与 JSON 无损、逐来源独立作答、MCP 包装/JSON 字符串/数组/单行载荷、从未成功来源显式无水位、已成功但无水位保留最近成功时间、显式水位更新时间优先、epoch 秒/毫秒解析、残缺/非法/零水位 fail-closed、缺查询/未知来源/载荷错误/来源不匹配 fail-closed）。
- 新增合成契约样例 `test/fixtures/gov/watermark-api.json`，显式声明 `_fixture.kind=synthetic-contract-shape`、`_fixture.not_a_receipt=true` 并记录建模依据（`market-catalog.json` fd-info 合同描述、`market-annotations.json` stream_health 注解、`web/public/domains.json` gov-politics demo.sample 字段形状、本故事验收）；不冒充实时回执。
- 在 `scripts/test-gov-politics-stories.mjs` 新增 `us-gov-watermark-api.acc-gov-wm-1` 与 `acc-gov-wm-2` 两条场景判据及 `GOV_STORIES_WATERMARK_FILE` 变异入口，并在输出中注明「合成契约样例，非 fd-info 实时回执」。
- 以当前 main 的 `product-blueprints/gov-politics.yaml`（version 10，已含 pkt-066 的 us-gov-stream-diff 登记）为底，在 `us-gov-watermark-api` 故事上登记 `links.changes: [gov-politics-watermark-api-evidence]`（附实现指针注释），version 10→11 并追加 history v11；故事正文、acceptance 文本与 `status: draft` 均不改。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-gov-wm-1` / `acc-gov-wm-2` 绑定到 `scripts/test-gov-politics-stories.mjs` 的可复跑命令。
- 新增 `specs/gov-politics-watermark-api-evidence/spec.md` 规格增量，锁住按来源机读返回水位值/条目 id/更新时间、从未成功抓取明确无水位不冒充、残缺 fail-closed，以及「合成样例不构成实时回执、故事保持 draft」的证据边界。

## Non-goals

- 不接 `fd-info` 线上 MCP 面、不伪造带日期的 `stream_health` 调用回执，不把 `us-gov-watermark-api` 改成 `verified`；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `draft` 状态；
- 不改 `server.js`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`（避免上次 land 的合并冲突）与既有 gov-politics 故事判据/实现；
- 不实现 `us-gov-watermark-regression-guard`（水位回退护栏）与 `us-gov-stream-diff` 本体，不超出本故事范围。

## Impact

- 代码/测试：`lib/gov-watermark-api.js`、`lib/gov-watermark-api.test.mjs`、`test/fixtures/gov/watermark-api.json`、`scripts/test-gov-politics-stories.mjs`。
- 文档/规格：`product-blueprints/gov-politics.yaml`、`openspec/changes/gov-politics-watermark-api-evidence/*`、`docs/tide/sprints/sprint-20261229-032154/pkt-079-change-summary/instance.json`。
- 无新增运行时依赖；仅在仓内以 node:test 与 CLI 探针执行。