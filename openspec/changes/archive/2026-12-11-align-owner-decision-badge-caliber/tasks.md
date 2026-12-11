# Tasks

## 1. 改口径

- [x]1.1 `server/routes/fleets.js` `GET /owner/board`：`openDecisions` 改 `db.countOwnerOpenDecisions(fleet.id)`。
- [x]1.2 `GET /overview`、`GET /:id/cockpit`：同改。
- [x]1.3 `server/fleet-architect.js`（~line 608）`GET /api/fleet-architect/fleets` 的 `openDecisions` 改 `db.countOwnerOpenDecisions(f.id)`（即 `fleet_list` roster）。
- [x]1.4 `server/fleet-digest.js`（~line 46/50）`renderDigest` 的「拍板待决」改 `db.countOwnerOpenDecisions(fleet.id)`（写入主人会话的日报）。
- [x]1.5 `openDecisionTop`/`topDecisionId` 从 owner 子集优先取（取不到回退），确保计数与深链同源。

## 2. 校准测试

- [x]2.1 扩 `test-fleet-owner-surface.mjs`（或新增）：插 26 owner + 40 deputy open，断言全部角标面（`/api/fleets`、`/:id`、`/owner/board`、`/overview`、`/:id/cockpit`、`/api/fleet-architect/fleets`、digest「拍板待决」）全为 26。
- [x]2.2 断言 deputy 40 只在常务岗队列视图出现（不进任何角标面）。
- [x]2.3 负例：把某面改回全量，测试红并点名该面。

## 3. 验证链

- [x]3.1 `openspec validate align-owner-decision-badge-caliber --strict` 通过。
- [x]3.2 `test:unit`（`scripts/test-fleet-owner-surface.mjs`）校准测试绿；证据：用例「校准: 26 owner + 40 deputy → 所有角标面=26，deputy队列=40」`node --test scripts/test-fleet-owner-surface.mjs` → `ℹ tests 10 / pass 10 / fail 0`。该用例插 26 owner + 40 deputy open，断言 `owner/board` 徽标 `openDecisions === 26` 且 `/:id/decisions` 抽屉标题 `openCount === 26`（并显式断言两者相等、同源 owner-only），另断言 `/api/fleets`、`/:id`、`/overview`、`/:id/cockpit`、`/api/fleet-architect/fleets`、digest「拍板待决 26 项」全为 26、deputy 队列 40、全量 open 66（26+40 口径分离）；web 徽标 (`OwnerBoardStrip` 读 `/owner/board`) 与抽屉标题 (`FleetsPage` 读 `/:id/decisions` 的 `openCount`) 同源于 `countOwnerOpenDecisions`，均为 26 非 66。web 侧无需改（如实显示服务端同口径数）。`biome check scripts/test-fleet-owner-surface.mjs` exit 0。全量 `test:unit`/公开仓 CI 与真机 ego 走查未在本机跑（8GB 规则），交 CI。
