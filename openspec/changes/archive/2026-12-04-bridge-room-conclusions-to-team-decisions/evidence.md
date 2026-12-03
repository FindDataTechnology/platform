# Evidence — 复现断点

基线：基于 `gitee/main` 的 worktree（HEAD `5535316c0`，`openspec(change): let a bound room elevate a conclusion to a team decision`）。

## 断点 1 — 房间决策端点只 resume AG-UI

`gateway/zhiyu/index.js` 的 `POST /api/zhiyu/rooms/:id/decisions/:interruptId` 只处理房间内 `approval_pending` 的应答并 resume run；不向任何舰队账写。

## 断点 2 — 唯一显式带出动作只写知识草稿

`zhiyu-promote.js::promoteRoomConclusion` 只 `knowledge.writeConcept`（`zhiyu:<roomId>/<seq>` 幂等、同形状）。房间结论没有任何通往 `decision_items` 的写路径。

## 断点 3 — `zy_rooms` 无团队绑定

`gateway/zhiyu/store.js` 的 `zy_rooms` 只有 `owner_email` / `account_id`，没有 `fleet_id`；房间与团队不是数据关系。

## 修复后验证基元

- `test/room-team-decision.test.mjs` — 形状/负例/幂等（先红后绿）。
- `test/fleets-db-room-decision.test.mjs` — `source_ref` 落库与按来源查回（先红后绿）。
- `test/zhiyu-store-room-fleet.test.mjs` — `fleet_id` 读写 + 晋升台账（先红后绿）。
- `test/fleets-room-decision-route.test.mjs` — 晋升 → open 决策项 → 主人 approve；重复幂等；跨队/非法来源被拒。
