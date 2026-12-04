# Tasks

## 1. 超长段硬切

- [x] 1.1 `documents-search.js` 的 `chunkText`：对单段 `para.length > CHUNK_TARGET` 的情况按 `CHUNK_TARGET` 硬切（每片保留 `CHUNK_OVERLAP`），不再整段成一块。验证：`chunkText("A".repeat(40000))` 产出多个 chunk 且每个 ≤ ~1200+overlap；`word `×1000 段落同样被切到目标附近。
- [x] 1.2 切分后 `loc` 仍指向原文正确偏移。验证：切片 loc 加原文可复原。

## 2. 向量补齐周期化

- [x] 2.1 `server/routes/documents.js` / 启动路径：把 `librarySearch.backfillVectors()` 加入启动与既有 `backfillChunks()` 同处的周期 pass（仅语义档启用时执行）。验证：注入一个 ready 但无向量的文档，周期 pass 后被补齐；瞬时失败下一趟重试成功。
- [x] 2.2 纯函数 `backfillVectors` 不变。

## 3. offset 字符体系统一

- [x] 3.1 `db.js` 的 `getDocumentPage` 与 `chunkText` 的 `loc` 统一字符体系（码点或 JS 索引二选一换算）。验证：含 emoji/星平面字符的文档，chunk 的 loc 经 `read_document` 读取命中正确文本（无偏移）。

## 4. 验收

- [x] 4.1 单测红绿对照：先写「40k 单段红成一个 chunk」「emoji 文档 loc 偏移」「缺向量文档永不补齐」的失败用例，再修到绿。
- [x] 4.2 真机/函数级：对一份长 PDF 抽出的单段文本建索引，chunks 均 ≤~1200；语义档开启后 backfill 周期补齐；含 emoji 的文档 read_document 命中正确。附证据。
