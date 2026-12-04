# Proposal

## Why

知识库启动对账按 `sources/` 前缀删页，用户在 sources 空间手建的页面每次重启被静默删除（数据丢失，无回收站）：

- `documents.js:108`：每次 `initStore` 调 `knowledge.reconcileSourceProjections(db.listDocuments())`。
- `fd-knowledge@0.1.2`（`package.json` 固定依赖，源码 `src/core/knowledge-store.js:857-864`）：`reconcileSourceProjections` 对**任意** id 以 `sources/` 开头且不在 documents 表里的 concept 调 `deleteConcept`。
- 但 `POST /api/knowledge/pages`（`fd-knowledge src/http/index.js:385-395`）接受任意 `space`，id = `space/slug`；`server/library-mcp.js` 的 `write_page.space` 同样无枚举约束。用户/agent 完全可以建 `sources/*` 页面。
- `docs/knowledge-wiki.md` 只把 `sources/<docId>` 描述为「入库文档的只读投影」，**未声明该空间为保留名/禁写**。

结果：在 sources 空间写过页 + 服务重启 → 人工内容被当孤儿投影删掉，无提示。这是确定性、不可逆的丢失。

## What Changes

- 对账判据从「前缀」收紧为「来源」：只删 `frontmatter.generated.by === "process:document-ingest"`（或 `sources[0].resource === "doc:<id>"`）且 doc id 不存在的页面；`notes/*` 与人工 `sources/*` 不受影响。
- 或把 `sources/` 改为显式保留空间，写入面拒绝用户/agent 写 `sources/*`（二选一或并用）。
- 修 fd-knowledge 包并升 paas 依赖版本。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `document-management` 的「只删文档投影」要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `fd-knowledge`（reconcileSourceProjections）、`paas/package.json`（依赖 bump）、`documents.js:108` 调用点。
- 影响人群：在 sources 空间建过页的用户/agent（数据丢失）。

**Non-goals**：不改入库投影的生成；不改 notes 空间。
