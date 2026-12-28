---
lane: fix
stories:
  - us-gov-stream-diff
---

# Change: gov-politics-stream-diff-evidence

## Why

`us-gov-stream-diff`（两个时点之间信息流的变化可查）在蓝图里没有承载 change，也没有可复跑的字段形状判据：政策研究员无法按指定区间回查某来源新增/更新的条目清单，写周报时的「本周新增」只能靠印象。`fd-info` 合同已有 `stream_health` 水位端点与 `list_since` 按发布时间倒序、`next_cursor` 翻页的列表接口（`market-catalog.json` / `market-annotations.json`），但仓内没有把它拼成两时点差分的纯函数实现与场景判据。

本 change 补齐故事证据载体与契约形状判据：新增 `lib/gov-stream-diff.js` 按两个水位端点对 `list_since` 分页做区间差分（新增=发布时间落在 `(from, to]`；更新=旧条目 `updated_at` 落在 `(from, to]`；陈旧/区间外/他源条目排除并计数，不凑数）；两端水位相同时显式返回空差分并附两端水位（`empty=true`, `reason="no_change"`）；分页未翻完、端点缺水位/不可解析、终点水位与差分条目对不上或水位变了而列表为空时 fail-closed。`scripts/test-gov-politics-stories.mjs` 以两条可复跑探针给出真实读数；样例 `test/fixtures/gov/stream-diff.json` 显式标注为**合成契约形状**（`_fixture.not_a_receipt=true`），不是 `fd-info` 实时回执，因此故事 `status` 保持 `draft`，不手改 `verified`。

## Stories

- `us-gov-stream-diff` — 两个时点之间信息流的变化可查（r-gov-analyst / r-domain-researcher）：指定两个时点，回查某来源在这段区间新增/更新的条目清单，返回条目 id 与时间并与两次水位差吻合；区间内无变化时明确返回空并附两端水位，不返回陈旧条目凑数。

## What Changes

- 新增 `lib/gov-stream-diff.js`：`diffSourceStream` 读取两个水位端点（`stream_health` 快照行或单源行，兼容 MCP `content`/`structuredContent` 包装）与 `list_since` 分页（`items`/`results`/`rows`/`records`/`entries`/`data` 或 `pages`），多页按 `next_cursor` 走到底；每源条目校验来源与 id/时间，按 `(from, to]` 分类 `new`/`updated` 并排序输出（`id`、`source`、`title`、`url`、`change`、`published_at`、`updated_at`、`time`、`time_ms`），附两端 `watermarks`、`watermark_diff`、`listing` 与守恒计数；所有缺口具名写 `gaps` 并 `ok=false`，不静默丢弃或编造字段。
- 新增 `lib/gov-stream-diff.test.mjs`（11 条单测：契约样例声明、两时点差分与区间边界/排除计数、MCP 包装与多种列表形状、无变化空差分附两端水位、水位变而空列表/分页未翻完 fail-closed、终点水位对账、端点与条目校验、仅区间内更新计入、同时间戳由 `watermark_item_id` 推进判定、时间解析）。
- 新增合成契约样例 `test/fixtures/gov/stream-diff.json`（`_fixture.kind=synthetic-contract-shape`、`_fixture.not_a_receipt=true`，建模依据 `market-catalog.json` fd-info 合同与 `market-annotations.json` `list_since` 注解，以及 `web/public/domains.json` 的 `stream_health` 字段形状）；不冒充实时回执。
- 在 `scripts/test-gov-politics-stories.mjs` 新增 `us-gov-stream-diff.acc-gov-diff-1` 与 `acc-gov-diff-2` 两条场景判据及 `GOV_STORIES_STREAM_DIFF_FILE` 变异入口，并在输出中注明「合成契约样例，非 fd-info 实时回执」。
- 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 9）为底，在 `us-gov-stream-diff` 故事上登记 `links.changes: [gov-politics-stream-diff-evidence]`（附实现指针注释），version 9→10 并追加 history v10；故事正文、acceptance 文本与 `status: draft` 均不改。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-gov-diff-1` / `acc-gov-diff-2` 绑定到 `scripts/test-gov-politics-stories.mjs` 的可复跑命令。
- 新增 `specs/gov-politics-stream-diff-evidence/spec.md` 规格增量，锁住两时点差分口径、无变化空差分附两端水位不凑数、fail-closed 边界，以及「合成样例不构成实时回执、故事保持 draft」的证据边界。

## Non-goals

- 不接 `fd-info` 线上 MCP 面、不伪造带日期的信息流调用回执，不把 `us-gov-stream-diff` 改成 `verified`；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `draft` 状态；
- 不改既有信息流/健康/告警路由/实体档案/政策作用面/政体指标等场景判据与实现；
- 不新增 `server.js` / RBAC 路由面，也不改动与当前 main 存在并行改动的宿主路由文件。

## Impact

- 代码/测试：`lib/gov-stream-diff.js`、`lib/gov-stream-diff.test.mjs`、`test/fixtures/gov/stream-diff.json`、`scripts/test-gov-politics-stories.mjs`。
- 文档：`product-blueprints/gov-politics.yaml`、`openspec/changes/gov-politics-stream-diff-evidence/*`、`docs/tide/sprints/sprint-20261229-032154/pkt-066-change-summary/instance.json`。
- 无新增运行时依赖；仅在仓内以 node:test 与 CLI 探针执行。
