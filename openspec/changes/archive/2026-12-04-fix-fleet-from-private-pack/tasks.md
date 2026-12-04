# Tasks

## 1. 复现（红）

- [x] 1.1 fixture：他人 private pack，陌生身份 `POST /api/fleets/from-pack` 修复前 201 —— 已由新增测试固化（修复后断言 404）。

## 2. 修复

- [x] 2.1 `from-pack` 读到 pack 行后判 `registry.visibleTo(pack, user, { admin: isAdmin(user) })`；不可见返回与缺失相同的 404。

## 3. 验证（绿 + 负例）

- [x] 3.1 `node --test scripts/test-facet-fleets.mjs`：陌生人对私有 pack 404 且零写入。
- [x] 3.2 正例：owner 私有 pack 201；公开 pack 对陌生人 201。
