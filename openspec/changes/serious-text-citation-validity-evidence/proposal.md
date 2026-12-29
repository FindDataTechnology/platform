---
lane: fix
stories:
  - us-st-citation-validity
---

# Change: serious-text-citation-validity-evidence

## Why

`us-st-citation-validity`（引证清单每条可单独验真到源）的实现已经在 2026-12-27 落地于本仓（sprint-20261227-222603 pkt-065，commit `2924dc3406`；2026-12-29 pkt-109 commit `06f33fed22` 补齐边界声明）：

- `lib/legal-text-citation-validity.js`：`revisitCitationList` 把一份导出的引证清单（`exportCitationList` 的 `items`，或 `stable_id`/`authority`/`publish_date`/`content` 形态的检索条目）逐条回访原文页——每条保留 `stable_id` + `provenance`（`source`/`stable_id`/`as_of`）与可回访原文的 `url`；回访后核对正文与清单摘要是否一致（`verified` / `mismatch`）；不可回访（找不到原文、源站不可达、回访校验抛错）→ `unreachable`，显式标注「不可回访」且条目保留在清单内；源站已撤下的条文 → `withdrawn`，标注「已撤下」并保留撤下前采集时点（`collected_at` = 清单 `provenance.as_of`，原 `provenance.as_of` 不改写）；声明 `total` 与 `items` 数不符直接抛 `INCOMPLETE_CITATION_LIST`，拒绝在残缺清单上出具回访结论；`renderRevisitList` 渲染 markdown/text/csv/json 均随产物带边界声明与逐条回访状态；
- `server/routes/legal-text.js`：`POST /api/legal-text/citations/revisit`（可传入导出清单或检索参数现查现导后逐条回访）；
- 测试与探针：`lib/legal-text-citation-validity.test.js`（9 条单测）、`server/routes/legal-text.test.js`（`us-st-citation-validity` 路由测试：回访原文一致且带链接、「已撤下」保留采集时点、不可回访不丢条、`INVALID_CITATION_LIST` / `INCOMPLETE_CITATION_LIST` 400）、`scripts/test-serious-text-stories.mjs` 的 `us-st-citation-validity.acc-st-cv-1|2` 两条场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的回访行为，也不把故事状态手改为 verified。

## Stories

- `us-st-citation-validity` — 引证清单每条可单独验真到源（r-lawyer / r-researcher）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-st-cv-1` / `acc-st-cv-2` 到可复跑探针 `scripts/test-serious-text-stories.mjs --story us-st-citation-validity --scenario acc-st-cv-1|2`。
2. 新增 `specs/serious-text-citation-validity-evidence/spec.md` 规格增量，锁住逐条回访验真到源、不可回访明确标注不丢条、「已撤下」保留撤下前采集时点、以及探针可执行证据口径。
3. `product-blueprints/serious-text.yaml`：为 `us-st-citation-validity` 登记 `links.changes: [serious-text-citation-validity-evidence]`，蓝图 version 15→16 并追加 history v16（故事正文与 `status: draft` 保持不变）。

## 判据口径

- `acc-st-cv-1`：默认语料以「合同」+ `preset=effective-only` 检索并整批导出引证清单（3 条），逐条回访：清单条数不变（不静默丢条），`counts.verified=3/3`，每条 `revisit_status=verified`、`excerpt_matches=true`、回访链接与原清单一致，且回访原文正文包含清单摘要；再移除 1 条原文制造不可回访，回访清单仍保留全部 3 条，该条 `revisit_status=unreachable` 且 `revisit_label` 含「不可回访」，仍保留出处与原文摘录；`stable_id`/`authority`/`publish_date`/`content` 形态条目同样能回访验真；Markdown 渲染含 `原文链接：` 与 `回访状态：回访一致`。
- `acc-st-cv-2`：清单采集时点为 `2026-12-01` 的 `statute:civil-code:577` 在回访时源站已撤下（`withdrawn:true`、`withdrawn_at:2026-12-20`、`source_status.reachable=false`）：回访清单仍为 3/3 条不丢，`counts.withdrawn=1`、`counts.unreachable=0`（不混同为普通不可回访），该条 `revisit_status=withdrawn`、`revisit_label` 含「已撤下」，`collected_at` 与 `provenance.as_of` 均保持撤下前采集时点 `2026-12-01`，保留清单摘要；Markdown 渲染产物含「已撤下」与 `2026-12-01`。
- 另有 `node --test lib/legal-text-citation-validity.test.js lib/legal-text-citation-export.test.js server/routes/legal-text.test.js` 全绿，其中 `server/routes/legal-text.test.js` 覆盖 `POST /api/legal-text/citations/revisit` 的「已撤下」/「不可回访」/残缺清单拒绝与回访原文一致路由行为。

## Non-goals

- 不改 `lib/legal-text-citation-validity.js` / `server/routes/legal-text.js` 的运行时行为，不重实现引证回访；
- 不改 `product-blueprints/serious-text.yaml` 的故事正文与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改 `us-st-citation-validity` 以外其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-text-citation-validity-evidence/*`、`product-blueprints/serious-text.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-text-stories.mjs`（`us-st-citation-validity.acc-st-cv-1|2`）与既有单测。