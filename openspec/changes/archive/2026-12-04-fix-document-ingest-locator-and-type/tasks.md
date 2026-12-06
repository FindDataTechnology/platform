# Tasks

## 1. locator 用真实分隔符长度

- [x] 1.1 `documents-search.js` 的 `chunkText`：用 `matchAll(/(?:\r?\n){2,}/g)` 按**原始**分隔符长度推进 cursor；`loc` 直接用原串偏移。CRLF 不归一（归一会让 loc 对不上存库原文），改由分隔符正则直接识别 `\r\n`。验证：段间 `\n\n\n`/`\r\n\r\n` 的 chunk loc 回读原文一致（drift=0）。
- [x] 1.2 与在途 `fix-documents-rag-chunk-and-vector` 的 hard-split/UTF-16 处理合并，避免冲突。

## 2. 不支持类型 415

- [x] 2.1 `server/routes/documents.js:32-36`：`typeForFilename` 返回 null 时 `res.status(415)`，不进 `addDocument`。验证：上传 `.exe`/无扩展名 → 415 明确文案，非 500。
- [x] 2.2 `documents.js` 的 `addDocument`：内部再校验一次 type（防 JSON 直传非法 type），非法即结构化错误。

## 3. 验收

- [x] 3.1 红绿对照：`\n\n\n` 多段 loc 漂移、未知扩展 500 → 修到绿。
- [x] 3.2 真机/函数级：`read_document(doc_id, loc)` 命中正确段落；上传不支持类型得 415。附证据。（`test/documents-chunk-locator.test.mjs`：三种分隔符逐 chunk `[...src].slice(loc,...)==text`、CRLF 切分数与 LF 相同、`addDocument({type:"exe"})` 抛 status=415；hard-split 40000 字符仍 38 chunk ≤1200、emoji loc 回读一致）
