# Proposal

票据: finddata-92

## Why

`documents` 表没有 owner 列（`db.js:67`），所有查询都是全局：

- `listDocuments()`（`db.js:2506`）返回全库文档；
- `getDocument(id)`（`db.js:2515`）按 id 直接取，不校验归属；
- `deleteDocument(id)`（`db.js:2495` 附近，经 `documents.js:181`）按 id 直接删；
- REST 面（`server/routes/documents.js:70-96`）的列表/读/删都不看 `req.user`。

在单进程（同一 SQLite 服务多身份）部署里，任一已登录用户可列出、读取、删除他人的文档与提取正文（`source_text`）。这是跨用户读写删，不是展示问题。

## What Changes

1. **schema 加 owner**：迁移 151 给 `documents` 加 `owner TEXT` + 索引；已有行在托管 cell（`CELL_USER_EMAIL` 已设）启动时回填为该 cell 主人，避免升级后旧文档「消失」。
2. **查询带 owner 过滤**：`upsertDocument` 写入 owner；`listDocuments(owner)` / `getDocument(id, owner)` / `deleteDocument(id, owner)` 在 owner 给定时加 `AND owner = ?`；owner 为空时保持旧的全局行为（无身份的 dev/单用户）。
3. **REST 门**：`server/routes/documents.js` 的列表/读/删/新增都从 `req.user.email`（小写归一）取 owner 传入；无 `req.user` 时按旧行为（auth 关闭的 dev）。

## Impact

- 文件：`db.js`（迁移 + 文档查询）、`documents.js`（owner 透传）、`server/routes/documents.js`（身份到 owner）。
- 风险：中——触及文档读路径。要回归：同一进程内 A 添加的文档，B 的列表不含、按 id 读 404、删 404；A 自己全部正常；内部 backfill/知识投影调用不带 owner，仍能看到全库（cell 内单主人）。
- 负例自证：A/B 各建一篇，B 调 list/get/delete 对 A 的 id ⇒ 不可见 / null / false，且 A 的行仍在。
