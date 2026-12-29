---
lane: fix
stories:
  - us-lt-caliber-retrieval
---

# Change: legal-text-caliber-retrieval-evidence

## Why

`us-lt-caliber-retrieval`（按文书口径检索，结果带口径维度）的实现已经在 2026-12-27 落地于本仓（sprint-20261227-222603 pkt-010，commit `7bba1a0d4a`，初版 `23fec7fd1c`）：

- `lib/legal-text-caliber.js`：`normalizeCaliber` 归一化并校验 `doc_type` / `level` / `validity` 与「仅现行有效」预设；`searchLegalText` 按口径严格过滤，命中逐条返回 `caliber` 三维度（code + 中文 label）与 `provenance` 三件套；口径过滤后零命中返回 `NO_RESULTS_UNDER_CALIBER` 空态与 `excluded_by_caliber` 计数，不放宽口径回填；
- `server/routes/legal-text.js`：`GET/POST /api/legal-text/search` 透传口径入参并回显生效口径；
- 测试与探针：`lib/legal-text-caliber.test.js`、`server/routes/legal-text.test.js`、`scripts/test-legal-text-stories.mjs`。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此仍把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、补齐/加强可复跑探针与 story-evidence change、双侧登记关系，不改已经生效的检索行为，也不把故事状态手改为 verified。

## Stories

- `us-lt-caliber-retrieval` — 按文书口径检索，结果带口径维度（r-legal-pro）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 A1/A2 到可复跑探针 `scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval --scenario A1|A2`，声明覆盖 `us-lt-caliber-retrieval.A1` / `us-lt-caliber-retrieval.A2`。
2. 加强 `scripts/test-legal-text-stories.mjs` 的 A1 探针：在「仅现行有效」过滤后逐条校验 `caliber` 维度字段之外，再断言响应回显生效口径与预设、`excluded_by_caliber` 与放宽查询全量差值一致、过滤结果仍覆盖法条/判例/政务三种文书类型；并补按 `doc_type`（`罚款` + `case`）与 `doc_type` + `level`（`罚款` + `govdoc` + `provincial`）经 REST 收窄的口径一致性断言。
3. 新增 `specs/legal-text-caliber-retrieval-evidence/spec.md` 规格增量，锁住按口径收窄、命中逐条携带口径维度、零命中空态不混入放宽结果与探针可执行证据口径。
4. `product-blueprints/legal-text.yaml`：为 `us-lt-caliber-retrieval` 登记 `links.changes: [legal-text-caliber-retrieval-evidence]`，蓝图 version 2→3 并追加 history v3（故事正文与 `status: ready` 保持不变）。

## 判据口径

- `A1`：内置语料含 `statute` / `case` / `govdoc` 三种文书类型，跨类型查询「合同」命中 3 类；`GET /api/legal-text/search?q=合同&preset=effective-only` 返回 3 条，全部 `caliber.validity=effective` 且逐条带 `doc_type` / `doc_type_label` / `level` / `level_label` / `validity` / `validity_label` 与 provenance 三件套；响应回显 `caliber.validity=effective` / `preset=effective-only`，`excluded_by_caliber=3` 与放宽口径命中数差值一致；另按文书类型收窄（`罚款` + `case` → 命中全为 `case/判例`）与按文书类型+层级收窄（`罚款` + `govdoc` + `provincial` → 1 条 `govdoc/省级`）逐条口径一致。
- `A2`：宽松查询「第一百零七条」本身命中断言为对照；`POST /api/legal-text/search`（`validity: effective`）返回 `total=0`、`hits=[]`，`empty_state.code=NO_RESULTS_UNDER_CALIBER` 且 message 明示「当前口径下无结果」与「现行有效」，`excluded_by_caliber >= 1`，响应全文不含被挡掉的已废止文书 `statute:contract-law:107` /「中华人民共和国合同法」。
- 另有 `node --test lib/legal-text-caliber.test.js server/routes/legal-text.test.js` 59 条全绿（含口径归一与非法值 400、doc_type/level/validity 过滤、中文别名、历史版本开关、真实 loopback HTTP 检索与零命中空态）。

## Non-goals

- 不改 `lib/legal-text-caliber.js` / `server/routes/legal-text.js` 的运行时行为，不重实现口径过滤；
- 不改 `product-blueprints/legal-text.yaml` 的故事正文、验收条文与 `status`（保持 `ready`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改 `us-lt-cited-conclusion` 等既已登记载体，不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/legal-text-caliber-retrieval-evidence/*`、`product-blueprints/legal-text.yaml`。
- 测试：`scripts/test-legal-text-stories.mjs`（A1 探针补口径回显、排除计数、多类型覆盖与 `doc_type` / `level` 收窄断言）。