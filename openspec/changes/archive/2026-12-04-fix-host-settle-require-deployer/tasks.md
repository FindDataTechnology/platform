# Tasks

## 1. 必填 deployed_by

- [x] 1.1 `gateway/packs-internal-routes.js` host-settle：解析并 trim `deployed_by`；缺失或空 ⇒ 400 `{ code: "DEPLOYER_REQUIRED" }`。
- [x] 1.2 查键与 404/409 分支都用该必填值，不再有 `deployer` 可选回退。

## 2. 红绿 + 负例

- [x] 2.1 扩展 `scripts/test-platform-billing.mjs` host-settle 用例：现有断言补上 `deployed_by`；新增「不带 deployed_by ⇒ 400 且余额不变」。
- [x] 2.2 新增多部署者用例：A、B 各部署同一 (pack, agent)，以 B 结算只扣 B。
- [x] 2.3 定向跑 `node --test scripts/test-platform-billing.mjs`，红→绿。
