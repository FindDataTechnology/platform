# Tasks — fix-auth-bridge-ledger

## 1. 台账补行

- [x] 1.1 从 `server/auth.js` 的 `INTERNAL_BRIDGES` 读准 scope（`POST /api/input-requests`；`GET /api/input-requests/:id` 与 `/wait`）
- [x] 1.2 在「Trust boundary and scope」台账表补 `input-request-bridge@internal` 一行，写明 route 侧归因
- [x] 1.3 其余正文与 7 条 scenario 逐字保留（不重命名任何 scenario）

## 2. 验证

- [x] 2.1 `openspec validate fix-auth-bridge-ledger --strict`
- [ ] 2.2 `node --test scripts/test-auth-trust-boundary.mjs` 6/6
- [ ] 2.3 归档后对账 `Totals`：`~1`（只改一条 requirement）

## 3. 未做

- [ ] 3.1 不加代码：这一行是把**已存在**的门写进台账，不新增/不放宽任何路径
