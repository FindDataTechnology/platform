# Proposal: align-owner-decision-badge-caliber

## Why

`agent-fleet-decision-delegate` 的「角标只计需要主人的事项」写得极硬：应用入口「等你 N」只计 **route=owner 的 open 条目**，且「**所有**展示该角标或等价计数的面 SHALL 采用同一口径……不得各自取全量或取含 deputy 的合计」；场景 `委托后角标下降` 给了可判数字：66 条 open 中 40 条路由 deputy → 主人角标计 **26**，不是 66。

对着 `server/routes/fleets.js` 核，**三个面取的是全量**：

- `GET /api/fleets/owner/board`（line 2279）：`openDecisions = listDecisions({fleetId, state:"open"}).length`——**不带 route 过滤**，把 route=deputy 的也算进去。而这个值正是 web 舰队坞 `OwnerBoardStrip` 的「等你 N」角标读数（`fleets.decisions.waitingBadge`，line 290-297）。
- `GET /api/fleets/overview`（line 2168）：`openDecisions: decisions.length`，同源全量。
- `GET /api/fleets/:id/cockpit`（line 2633）：`openDecisions: decisions.length`，同源全量。

而同文件 `/api/fleets`（line 4797）与 `/:id`（line 5095）用的是 `countOwnerOpenDecisions`（**对**）。**同一文件两种口径并存**——这正是 spec 明令禁止的「各自取全量」。

为什么一路绿：`test-fleet-owner-surface.mjs` 对 owner/board 的 `openDecisions` 只断言 `typeof === "number"`，**从不测 route 过滤**；spec 场景「20/26、抽屉标题=徽标」无对应测试。`countOwnerOpenDecisions` 写好了却有三个面没用它。

## What Changes

- 三个面（`/owner/board`、`/overview`、`/:id/cockpit`）的 `openDecisions` 一律改用 `countOwnerOpenDecisions`（route=owner 的 open），与 `/api/fleets`、`/:id` 统一口径。
- `openDecisionTop` 的深链选择本就用 `find(d => d.route==="owner")`——保留，但计数与深链现在同源（避免计数含 deputy 而深链指 owner 的错位）。
- 补测试：造 40 deputy + 26 owner 的 open，断言三面 `openDecisions === 26`（不是 66）；deputy 40 只出现在常务岗视图。

## Capabilities

### Modified Capabilities

- `agent-fleet-decision-delegate`: 把「所有面同一口径、不得取全量」从规则落地为「三个曾取全量的面已改为 owner-only，且被 26/40 测试钉住」。

## Impact

- `server/routes/fleets.js`：`/owner/board`、`/overview`、`/:id/cockpit` 三处 `openDecisions` 改用 `countOwnerOpenDecisions`。
- `scripts/test-fleet-owner-surface.mjs`（及/或新的校准测试）：补 26-vs-40 断言。
- web `OwnerBoardStrip` 无需改（它如实显示服务端给的数；修在服务端）。
- 无 schema 迁移（`countOwnerOpenDecisions` 已存在）。
