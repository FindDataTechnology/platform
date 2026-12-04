# Tasks

## 1. schema 与查询

- [x] 1.1 `db.js` 迁移 151：`ALTER TABLE documents ADD COLUMN owner TEXT` + `CREATE INDEX idx_documents_owner ON documents(owner)`。
- [x] 1.2 迁移后若 `CELL_USER_EMAIL` 已设，回填 `UPDATE documents SET owner = lower(?) WHERE owner IS NULL`。
- [x] 1.3 `upsertDocument` 写 owner；`listDocuments(owner?)`、`getDocument(id, owner?)`、`deleteDocument(id, owner?)` 按 owner 过滤，`deleteDocument` 返回是否真删。

## 2. 模块与路由

- [x] 2.1 `documents.js`：`addDocument` 接收 owner；`listDocuments(owner?)`、`getDocumentContent(id, owner?)`、`removeDocument(id, owner?)` 透传。
- [x] 2.2 `server/routes/documents.js`：从 `req.user?.email` 取归一化 owner，传入 list/get/delete/add。

## 3. 红绿 + 负例

- [x] 3.1 新增 `scripts/test-documents-owner.mjs`：A/B 两 owner 各建文档；B 的 list 不含 A、get 返回 null、delete 返回 false 且 A 行仍在；A 自己的读删正常；无 owner 的内部调用仍见全库。
- [x] 3.2 定向跑 `node --test scripts/test-documents-owner.mjs`，红→绿。
