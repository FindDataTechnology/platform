---
lane: fix
stories:
  - us-gov-dossier-timeline
---

# Change: gov-politics-dossier-timeline-evidence

## Why

`us-gov-dossier-timeline`（实体档案的时间线可扩读）的实现已经在 2026-12-28 落地于本仓（sprint-20261227-222603 pkt-060，commit `180fc660ba`）：

- `lib/entity-dossier-timeline.js`：`expandDossierTimeline(dossier)` 把 `us-gov-entity-dossier` 上游实体档案展开为完整时间线——事件按解析后的时间升序排序（同时间保持档案顺序，时间不可解析的记录留在末尾并标 `undated: true`，不静默丢弃）；每条带归一化来源 `{id, label, url}`，无来源记录保留并标 `source_missing: true` 不编造出处；展开条数与档案声明计数对照（`declared_count` / `count_matches`），不一致显式暴露；同一事实的来源冲突（共享 conflict key / claim id，或同标题跨来源读数/时间不一致）形成冲突组，两条记录都留在时间线并逐条标 `conflict`，`conflicts[].readings[]` 并排保留两来源各自读数；
- 测试与探针：`lib/entity-dossier-timeline.test.mjs`（10 条单测）、`test/fixtures/gov/entity-dossier.json`（乱序 6 事件 + 1 组来源冲突的上游档案样例）、`scripts/test-gov-politics-stories.mjs` 的 `us-gov-dossier-timeline.acc-gov-tl-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描仍把它判成 gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的时间线展开实现，也不把故事状态手改为 verified。

## Stories

- `us-gov-dossier-timeline` — 实体档案的时间线可扩读（r-domain-researcher / r-gov-analyst）：从档案页展开该实体的完整时间线（事件、来源、时间），冲突被并排标注。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-gov-tl-1` / `acc-gov-tl-2` 到可复跑探针 `scripts/test-gov-politics-stories.mjs --story us-gov-dossier-timeline --scenario acc-gov-tl-1|2`。
2. 新增 `specs/gov-politics-dossier-timeline-evidence/spec.md` 规格增量，锁住按时间排序且每条带来源、条数与档案计数一致、来源冲突并排保留两侧读数不静默丢弃其一，以及场景判据必须由可复跑探针给出真实读数的口径。
3. `product-blueprints/gov-politics.yaml`：为 `us-gov-dossier-timeline` 登记 `links.changes: [gov-politics-dossier-timeline-evidence]`，蓝图 version 6→7 并追加 history v7（故事正文、acceptance 文本与 `status: draft` 保持不变）。

## 判据口径

- `acc-gov-tl-1`：读取 `test/fixtures/gov/entity-dossier.json`（上游档案形状：`counts.events=6`，事件故意乱序，`GOV_STORIES_DOSSIER_FILE` 可指向变异副本做负例对照），调用 `expandDossierTimeline` 后展开 6 条事件按时间升序排列、每条时间可解析且带 `source.id`/`source.label`、`count === declared_count === 6` 且 `count_matches === true`，不丢记录。
- `acc-gov-tl-2`：同一档案中 `bill-vote-2023` 两条来源冲突记录（甲通讯社 2023-03-01 表决通过 vs 乙通讯社 2023-03-05 表决通过）形成 1 组 `status: "conflict"` 冲突组，`readings[]` 保留两来源各自读数（各带 event_id/source/reading/time），两条记录均留在时间线且都标注同一冲突组 id，不静默丢弃其一。
- 另有 `node --test lib/entity-dossier-timeline.test.mjs` 10/10 通过，覆盖排序、计数不符暴露、冲突与相互印证区分、跨源同标题分歧、无来源保留、无日期与降序、nested 包装、时间与来源解析、空档案等边界。

## Non-goals

- 不改 `lib/entity-dossier-timeline.js` 与 `lib/entity-dossier-timeline.test.mjs` 的既有实现/用例；
- 不改 `scripts/test-gov-politics-stories.mjs` 的既有场景判据与 `test/fixtures/gov/entity-dossier.json`；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `draft` 状态，不把故事手改成 `verified`。

## Impact

- 文档/规格：`openspec/changes/gov-politics-dossier-timeline-evidence/*`、`product-blueprints/gov-politics.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-gov-politics-stories.mjs`（`us-gov-dossier-timeline.acc-gov-tl-1|2`）与 `lib/entity-dossier-timeline.test.mjs`（10 条单测），无新增运行时依赖。