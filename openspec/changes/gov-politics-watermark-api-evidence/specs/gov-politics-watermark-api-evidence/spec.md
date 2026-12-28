# Delta for gov-politics-watermark-api-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-watermark-api`（水位可机读——按来源取当前水位与更新时间）的两条验收场景口径与可复跑证据边界：以本仓读取器 `lib/gov-watermark-api.js` 从 `fd-info/stream_health` 契约形状按来源取出当前水位值、对应条目 id 与更新时间（全部机读字段），从未成功抓取时明确返回无水位状态而不以 0 或空对象冒充；用合成契约样例（显式标注 `not_a_receipt`）跑通探针，不伪造 fd-info 实时调用回执，故事保持 `draft`。

## ADDED Requirements

### Requirement: 按来源机读返回当前水位值、条目 id 与更新时间

`readSourceWatermark` SHALL 从 `fd-info/stream_health` 契约形状（单行来源、`{sources:[...]}` / `{rows:[...]}` 快照、JSON 字符串，或 MCP `content` / `structuredContent` / result 包装）按 `source` id 取出对应行；该来源有水位时 MUST 返回 `state="watermark"`、`has_watermark=true`，并同时给出当前水位值（`watermark_published` / `watermark.published_at`）、对应条目 id（`watermark_item_id` / `watermark.item_id`）与更新时间（`updated_at` / `watermark.updated_at`，优先 `watermark_updated_at`，否则 `last_success_at`），附可比较的毫秒字段（`published_ms` / `updated_ms`）且结果可无损 JSON 机读；残缺水位（缺条目 id、缺更新时间、非法时间、零水位）与来源不匹配 MUST fail-closed（`ok=false`、`watermark=null` + 具名 `gaps`），不得返回部分对象或编造字段。

#### Scenario: 有连续水位记录的来源返回水位值、条目 id 与更新时间（acc-gov-wm-1）

- **GIVEN** 合成契约样例 `test/fixtures/gov/watermark-api.json`（`_fixture.not_a_receipt=true`）中 `cn-gov` 行含 `watermark_published=2026-12-04T00:00:00Z`、`watermark_item_id=fe660be18facca16f3f5a3c688b4043ad74cba8f`、`last_success_at=2026-12-06T12:16:45Z`
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-api --scenario acc-gov-wm-1`
- **THEN** 退出 0；`readSourceWatermark({source:"cn-gov", stream_health: snapshot})` 返回 `ok=true`、`state="watermark"`、`has_watermark=true`，水位值/条目 id/更新时间与样例一致且毫秒可解析、JSON 无损；经 MCP `content[].text` 包装与单行载荷同样可取；非法水位时间、零水位、缺条目 id、缺更新时间与单行来源不匹配负例均 fail-closed

### Requirement: 从未成功抓取的来源明确返回无水位状态

某来源从未成功抓取（无 `watermark_published` / `watermark_item_id` 且无 `last_success_at`）时，`readSourceWatermark` SHALL 返回 `ok=true`、`state="no_watermark"`、`has_watermark=false`、`reason="never_succeeded"` 且 `watermark=null`（以及 `watermark_published` / `watermark_item_id` / `updated_at` / `updated_ms` / `last_success_at` 均为 `null`），MUST NOT 返回 `0` 或空对象 `{}` 冒充水位；已成功抓取但尚无水位的来源（如 `govcn`）MUST 同样返回 `state="no_watermark"`、`reason="watermark_missing"` 并保留 `last_success_at`；未知来源、缺载荷与缺来源查询 MUST fail-closed（`ok=false`、`state="error"` + 具名 `gaps`），不得伪装成无水位。

#### Scenario: 从未成功抓取的来源返回明确无水位状态（acc-gov-wm-2）

- **GIVEN** 合成契约样例中 `sse-interaction` 行 `status="error"`、`watermark_published=null`、`last_success_at=null`；`govcn` 行 `status="ok"`、`watermark_published=null`、`last_success_at=2026-12-05T21:17:06Z`
- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-api --scenario acc-gov-wm-2`
- **THEN** 退出 0；`sse-interaction` 返回 `state="no_watermark"`、`has_watermark=false`、`reason="never_succeeded"`、`watermark=null`（非 0、非空对象），全部水位时间字段为 `null`；`govcn` 返回 `state="no_watermark"`、`reason="watermark_missing"` 且保留 `last_success_at`；未知来源返回 `source_not_found`、缺载荷返回 `payload_missing`，均 fail-closed

### Requirement: 故事场景判据以可复跑探针为证据，合成样例不构成实时回执

`us-gov-watermark-api` 的两条场景判据 SHALL 由 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-api --scenario acc-gov-wm-1|acc-gov-wm-2` 产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；`GOV_STORIES_WATERMARK_FILE` 指向变异副本时判据 MUST 具名报红。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-watermark-api-evidence` 并检视 `product-blueprints/gov-politics.yaml`
- **THEN** 2 条场景声明 valid；`us-gov-watermark-api` 的 `links.changes` 含 `gov-politics-watermark-api-evidence`；样例 `_fixture.not_a_receipt=true` 且故事状态仍为 `draft`（不把合成样例当实时回执标 verified）