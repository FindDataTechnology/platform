# Tasks

## 1. 改口径

- [ ] 1.1 `server/routes/fleets.js` `GET /owner/board`：`openDecisions` 改 `db.countOwnerOpenDecisions(fleet.id)`。
- [ ] 1.2 `GET /overview`、`GET /:id/cockpit`：同改。
- [ ] 1.3 `server/fleet-architect.js`（~line 608）`GET /api/fleet-architect/fleets` 的 `openDecisions` 改 `db.countOwnerOpenDecisions(f.id)`（即 `fleet_list` roster）。
- [ ] 1.4 `server/fleet-digest.js`（~line 46/50）`renderDigest` 的「拍板待决」改 `db.countOwnerOpenDecisions(fleet.id)`（写入主人会话的日报）。
- [ ] 1.5 `openDecisionTop`/`topDecisionId` 从 owner 子集优先取（取不到回退），确保计数与深链同源。

## 2. 校准测试

- [ ] 2.1 扩 `test-fleet-owner-surface.mjs`（或新增）：插 26 owner + 40 deputy open，断言全部角标面（`/api/fleets`、`/:id`、`/owner/board`、`/overview`、`/:id/cockpit`、`/api/fleet-architect/fleets`、digest「拍板待决」）全为 26。
- [ ] 2.2 断言 deputy 40 只在常务岗队列视图出现（不进任何角标面）。
- [ ] 2.3 负例：把某面改回全量，测试红并点名该面。

## 3. 验证链

- [ ] 3.1 `openspec validate align-owner-decision-badge-caliber --strict` 通过。
- [ ] 3.2 GitHub 公开仓：`test:unit` 中校准测试绿；web 舰队坞「等你 N」数值 = 抽屉标题 = 26（非 66）。
