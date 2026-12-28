# Delta for gov-politics-stream-diff-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-stream-diff`（两个时点之间信息流的变化可查）的两条验收场景口径与可复跑证据边界：以本仓契约形状差分器 `lib/gov-stream-diff.js` 把 `fd-info/stream_health` 的两端水位与 `fd-info/list_since` 分页拼成区间差分，用合成契约样例（显式标注 `not_a_receipt`）跑通探针；不伪造 `fd-info` 实时调用回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 两时点差分返回区间内新增/更新条目清单并与终点水位对账

`diffSourceStream` SHALL 接收某来源的两个水位端点（`from`/`to`，支持 `stream_health` 快照按 `source` 取行或单源行，兼容 MCP 包装）与 `list_since` 分页，按 `(from, to]` 分类来源匹配条目：发布时间落在区间内为 `new`，旧条目 `updated_at` 落在区间内为 `updated`。返回条目 MUST 逐条带 `id` 与可解析时间且落在区间内；起点、陈旧、区间外与他源条目 MUST 排除并计数。两端水位不同时终点 `watermark_item_id` MUST 出现在清单且无更晚条目，否则 `end_watermark_item_mismatch` fail-closed；水位变了但清单为空 MUST `diff_empty_despite_watermark_change` fail-closed。

#### Scenario: 指定区间回查返回新增/更新条目清单（acc-gov-diff-1）

- **GIVEN** 合成契约样例 `test/fixtures/gov/stream-diff.json`（`_fixture.not_a_receipt=true`，建模依据 `market-catalog.json` fd-info 合同与 `market-annotations.json` `list_since` 的 `next_cursor` 分页注解）与 `web/public/domains.json` 的 `stream_health` 字段形状
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-stream-diff --scenario acc-gov-diff-1`
- **THEN** 退出 0；`cn-gov` 两端水位 `2026-12-03T00:00:00Z` → `2026-12-06T00:00:00Z` 返回 4 条（新增 3 / 更新 1），逐条带 `id` 与时间且都在 `(from, to]` 内，最新条目 `cn-gov:2026-12-06:doc-0006` 对得上终点水位；陈旧/区间外/他源条目均被排除且扫描条数守恒；终点水位对不上或分页未翻完的负例 fail-closed

### Requirement: 端点缺项与分页不完整 fail-closed，不编造水位

`diffSourceStream` SHALL 在 `list_since` 末页仍有 `next_cursor` 或 `has_more=true` 时记 `stage="listing"`/`reason="list_incomplete"` gap 并 fail-closed；端点缺水位、水位时间不可解析、缺 `watermark_item_id` 或起点晚于终点时 MUST 具名 gap 并 fail-closed，不得把 null 当 0 或编造水位；多页 MUST 按 `next_cursor` 走完并把页数记入 `listing.pages` 与 `counts.pages`。

#### Scenario: 分页未翻完与端点缺水位均判红

- **GIVEN** 合成契约样例的两页 `list_since` 与 `stream_health` 端点
- **WHEN** 仅提供首页（`next_cursor` 未清）或把端点水位置为 null 后调用 `diffSourceStream`
- **THEN** `ok=false`：分页不完整返回 `listing/list_incomplete`；端点缺水位返回 `watermark/watermark_missing` 且 `watermarks` 对应字段保持 `null`，不编造水位值

### Requirement: 区间内无变化时明确返回空并附两端水位，不返回陈旧条目凑数

当某来源两端水位一致（`watermark_published` 相同且 `watermark_item_id` 相同）时，`diffSourceStream` SHALL 返回 `ok=true`、`empty=true`、`reason="no_change"`、`items=[]`，并在结果中完整保留 `watermarks.from` 与 `watermarks.to` 两端水位（含 `watermark_published`、`watermark_item_id` 等字段）；列表中的陈旧条目、区间外条目与他源条目 MUST 被排除并计入 `counts.excluded_stale` / `excluded_after_interval` / `excluded_out_of_source`，不得为凑数放进 `items`。若两端水位已变化却给出空列表，MUST 按 fail-closed 处理（`ok=false` 且 `reason≠"no_change"`）。

#### Scenario: 区间内无变化回查返回空并附两端水位（acc-gov-diff-2）

- **GIVEN** 合成契约样例中该来源两端水位相同（`from=to=end` 快照），列表仍带终点水位条目本身与更早陈旧条目
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-stream-diff --scenario acc-gov-diff-2`
- **THEN** 退出 0；返回 `empty=true`、`reason="no_change"`、`items.length=0`，`watermarks.from`/`watermarks.to` 均为 `2026-12-06T00:00:00Z` / `cn-gov:2026-12-06:doc-0006`；8 条扫描条目全部排除（stale 6 + 区间外 1 + 他源 1），不凑数；空列表回查同样判过；两端水位已变而列表为空的负例 fail-closed（`diff_empty_despite_watermark_change`）

### Requirement: 故事场景判据以可复跑探针为证据，合成样例不构成实时回执

`us-gov-stream-diff` 的两条场景判据 SHALL 由 `node scripts/test-gov-politics-stories.mjs --story us-gov-stream-diff --scenario acc-gov-diff-1|acc-gov-diff-2` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`GOV_STORIES_STREAM_DIFF_FILE` 指向变异副本时判据 MUST 具名报红。样例文件 MUST 显式声明 `_fixture.kind="synthetic-contract-shape"` 与 `_fixture.not_a_receipt=true`，不得作为 `fd-info` 实时调用回执。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-stream-diff-evidence` 并检视 `product-blueprints/gov-politics.yaml`
- **THEN** 2 条场景声明 valid；`us-gov-stream-diff` 的 `links.changes` 含 `gov-politics-stream-diff-evidence`；样例 `_fixture.not_a_receipt=true` 且故事状态仍为 `draft`（不把合成样例当实时回执标 verified）
