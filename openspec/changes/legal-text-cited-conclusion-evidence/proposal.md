---
lane: fix
stories:
  - us-lt-cited-conclusion
---

# Change: legal-text-cited-conclusion-evidence

## Why

`us-lt-cited-conclusion`（结论带出处，引用可回链）的实现已经在 2026-12-27 落地于本仓（sprint-20261227-222603 pkt-045，commit `4e857523aa`）：

- `lib/legal-text-citations.js`：每条结论附到语料原文的引用（文档 + 1-based 段落号 + 稳定 anchor + 原文 quote + 段落/文档/解析回链 URL）；来源缺失或不可读时保留结论与引用并显式标注「出处不可达」；
- `server/routes/legal-text.js`：`GET/POST /api/legal-text/search`、`POST /api/legal-text/citations/expand`、`GET/POST /api/legal-text/citations/resolve`、`GET /api/legal-text/documents/:stableId` 与 `/paragraphs/:n` 回链视图；
- 测试与探针：`lib/legal-text-citations.test.js`、`server/routes/legal-text.test.js`（含真实 loopback HTTP 回链）、`scripts/test-legal-text-stories.mjs`。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因此持续把它列为 story gap，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、补齐可复跑探针与 story-evidence change、双侧登记关系，不改已经生效的引用行为，也不把故事状态手改为 verified。

## Stories

- `us-lt-cited-conclusion` — 结论带出处，引用可回链（r-legal-pro / r-agent）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 A1/A2 到可复跑探针 `scripts/test-legal-text-stories.mjs --story us-lt-cited-conclusion --scenario A1|A2`，声明覆盖 `us-lt-cited-conclusion.A1` / `us-lt-cited-conclusion.A2`。
2. 加强 `scripts/test-legal-text-stories.mjs` 的 A1 探针：在逐条引用回链校验之外，再调用 `POST /api/legal-text/citations/expand` 展开每条结论的全部引用，断言展开结果 `reachable=true`、逐条标「出处可达」且原文与真实段落一致；并内置负例——越界段落（9999）的伪造引用必须判「出处不可达」，证明位置校验不接受凭空拼出的位置。
3. 新增 `specs/legal-text-cited-conclusion-evidence/spec.md` 规格增量，锁住引用回链、出处不可达标注与探针可执行证据口径。
4. `product-blueprints/legal-text.yaml`：为 `us-lt-cited-conclusion` 登记 `links.changes: [legal-text-cited-conclusion-evidence]`，蓝图 version 1→2 并追加 history v2（故事正文与 `status: ready` 保持不变）。

## 判据口径

- `A1`：`GET /api/legal-text/search?q=合同&preset=effective-only` 返回 3 条结论，逐条带引用（文档 + 段落号 + anchor + 原文 quote）；每条引用经 `resolveCitation`、段落回链 URL、文档回链锚点、resolve URL 与 `POST /api/legal-text/citations/expand` 展开后全部 `reachable=true`、标「出处可达」，quote 与内置语料真实段落一致、锚点 `#pN` 真实存在；越界段落的伪造引用判「出处不可达」。
- `A2`：来源缺失（无 `source`/provenance）与来源不可读（`source_path` 指向不存在文件）的两条结论都保留在检索结果中（`total=2`），引用不丢条，`source_status.reachable=false` 且 `source_status.label` / `hit.label` / `warnings` / `conclusion` 均明示「出处不可达」；`expand`、`resolve` 与回链落点都返回 `reachable=false` 且标「出处不可达」，保留原引文与位置。
- 另有 `node --test lib/legal-text-citations.test.js server/routes/legal-text.test.js lib/legal-text-similar-case.test.js lib/legal-text-citation-export.test.js` 45 条全绿，其中 `server/routes/legal-text.test.js` 覆盖真实 loopback HTTP 检索与回链。

## Non-goals

- 不改 `lib/legal-text-citations.js` / `lib/legal-text-caliber.js` / `server/routes/legal-text.js` 的运行时行为，不重实现引用回链；
- 不改 `product-blueprints/legal-text.yaml` 的故事正文与 `status`（保持 `ready`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改 `us-lt-caliber-retrieval` 等其他故事的载体状态；
- 不改历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/legal-text-cited-conclusion-evidence/*`、`product-blueprints/legal-text.yaml`。
- 测试：`scripts/test-legal-text-stories.mjs`（A1 探针补 `expand` 展开与伪造越界段落负例）。