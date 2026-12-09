# Design

## Context

- `server/routes/fleets-db.js` 同时有 `countOpenDecisions`（全量）与 `countOwnerOpenDecisions`（`state='open' AND route='owner'`）。
- `server/routes/fleets.js`：
  - `GET /` (line 4797) 与 `GET /:id` (5095) → `countOwnerOpenDecisions` ✓
  - `GET /owner/board` (2279)、`GET /overview` (2168)、`GET /:id/cockpit` (2633) → `listDecisions({state:"open"}).length`（全量）✗
- web `OwnerBoardStrip` 读 `/owner/board` 的 `openDecisions` 作「等你 N」；`TeamsOverviewBoard` 汇总 `openDecisions`。
- 测试现状：`test-fleet-owner-surface.mjs` 只断言 `typeof openDecisions === "number"`。

## Goals / Non-Goals

**Goals:**
- 三个面改 owner-only，与 `/api/fleets`、`/:id` 一致。
- 26-vs-40 校准测试钉住，防回退。

**Non-Goals:**
- 不改 `/api/inbox`（它已按 owner 聚合，是不同端点）。
- 不改 deputy 队列视图（它要全量/含 deputy，是常务岗自己的面）。
- 不改 DB 函数（`countOwnerOpenDecisions` 已存在且正确）。

## Decisions

### D1. 三面直接用 `countOwnerOpenDecisions`

`openDecisions` 改为 `db.countOwnerOpenDecisions(fleet.id)`。`openDecisionTop`/`topDecisionId` 的来源保持不变（已 `find(route==="owner")` 优先），但为确保「计数与深链同源」，top 也从 owner 子集取，取不到再回退（保持既有回退韧性）。

### D2. 校准测试造 26/40

新增/扩测试：插 26 条 route=owner + 40 条 route=deputy 的 open 决策，断言 `/owner/board`、`/overview`、`/:id/cockpit`、`/api/fleets`、`/:id` 五面 `openDecisions` 全为 26。这是 spec 场景的直接机器化。

**备选**：只改 owner/board（web 唯一直接读）。否决——spec 明写「所有面」，overview/cockpit 也被 TeamsOverviewBoard 汇总，同一 file 两种口径本身就是缺陷源。

## Risks / Trade-offs

- **performance**：`countOwnerOpenDecisions` 是单条 SQL COUNT，与全量 `listDecisions` 相比更轻（不再拉全部行），无退化。
- **overview/cockpit 下游**：若有客户端用这些字段当「全部未决」展示（非角标语义），改后会变小。核实：目前这些字段都用于「等你/未决数」角标语义（spec 层面），改动即修正。若发现某处确需「含 deputy 全量」，应另立字段而非复用该名。
