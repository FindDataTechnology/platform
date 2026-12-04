# Proposal

## Why

文档摄入/索引两处正确性缺陷：

1. **分块 locator 在 3+ 连续换行时系统性偏移。** `documents-search.js` 契约：`loc` 是原始 source text 字符偏移，供 `read_document` 回读。`chunkText` 用 `src.split(/\n{2,}/)`（`:52`）丢掉真实分隔符长度，却统一按 `sep.length = 2`（`:58`/`:80`/`:91`）累计 cursor。源文出现 3+ 连续换行（PDF 抽取、Markdown 空行常见）时每个边界少记，后续所有 chunk 的 `loc` 越飘越早。已对纯函数红绿复现：段间 `\n\n\n` 时 chunk2 drift=-1、chunk9 drift=-8；段间 `\n\n` 时全 drift=0。后果：`search_library` snippet 正确，但 `read_document(doc_id, loc)` 从更早位置读、边界多时跨段。CRLF 文档另有一层（`\r\n\r\n` 不命中 `\n{2,}`）。
2. **不支持的文件类型返回 500 + SQLite 错误，而非承诺的 415。** `documents.js:26` 注释写「Unsupported extensions rejected (HTTP 415)」，实际无扩展名校验：`typeForFilename` 未知扩展返回 `null`（`:45`），`addDocument` 在 `try` 之外 `db.upsertDocument({type:null})`（`:129`）撞 `type TEXT NOT NULL`（`db.js:70`），异常冒到路由 catch → `500 NOT NULL constraint failed: documents.type`。移动端/小程序/桌面拖拽均可送任意文件。

## What Changes

- **locator 用原始分隔符长度**：用带索引匹配（`matchAll(/\n{2,}/g)`）按真实分隔符长度推进 cursor；`loc` 直接用原串偏移，不靠重排后长度反推。CRLF 归一后再切。
- **类型校验 415**：路由在 `addDocument` 前对 `typeForFilename` 结果判空返回 415；`addDocument` 内也加一次（防 JSON 直传非法 type）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 documents 定位契约与 415 承诺，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `documents-search.js`（chunkText）、`documents.js`（addDocument）、`server/routes/documents.js`（415）。
- 影响人群：知识库精读定位、上传不支持文件类型的用户。

**Non-goals**：不改分块目标大小/overlap；不改支持类型集合（chunkText hard-split 与 UTF-16 offset 已由在途 `fix-documents-rag-chunk-and-vector` 覆盖，本 change 只补换行分隔符长度与 415）。
