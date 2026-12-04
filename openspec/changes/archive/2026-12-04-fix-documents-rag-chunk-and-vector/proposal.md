# Proposal

## Why

文档 RAG 三处与承诺不符：

1. **分块无单段上限。** `documents-search.js:28-44` 的 `chunkText` 只在「已有 buf」时按 `CHUNK_TARGET=1200` 软切；单个超长段落（PDF 常见：抽取文本只有单换行、无空行）原样成为一个巨大 chunk。实测 `chunkText("A".repeat(40000))` → 1 chunk、40000 字符；普通 `word `×1000 段落 → chunk 4999 字符（远超 1200）。影响 FTS 排序粒度。
2. **语义向量失败永不重试。** `backfillVectors`（`documents-search.js:439`）只在 `PUT /api/library/semantic-rung`（`server/routes/documents.js:184`）调用；启动/定时都没有。瞬时嵌入失败后该文档永久不在向量检索里，注释「下一趟会重试」不成立。
3. **offset 字符体系不一致。** `chunkText` 的 `loc` 是 JS UTF-16 索引（`:31` 注释），`read_document` 的 cursor 走 SQLite `substr`（码点索引）；含 emoji/星平面字符时 `loc` 与读取位置偏移。

## What Changes

- **硬切超长段**：`chunkText` 对超过 `CHUNK_TARGET` 的单段按目标长度硬切（保留 `CHUNK_OVERLAP`），保证任意输入产出多个 ≤~1200 的 chunk。
- **向量补齐有周期**：把 `backfillVectors()` 加入启动与既有 `backfillChunks()` 同处的周期 pass（仅在语义档启用时跑），瞬时失败可被下一趟重试。
- **offset 统一**：`loc` 与读取 cursor 用同一字符体系（统一为码点，或在 SQL 侧按 JS 索引换算）。
- 补单测：40k 单段 → 多个 ≤~1200 chunk；含 emoji 的 loc 能被 `read_document` 正确读取。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有 `documents` RAG 分块/向量/定位实现，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `documents-search.js`（chunkText、backfillVectors 调度）、`server/routes/documents.js`（周期 pass）、`db.js`（getDocumentPage offset）。
- 影响人群：知识库文档检索质量；语义档启用后的覆盖率。

**Non-goals**：不改语义档开关默认值；不改检索评分算法。
