# Proposal

## Why

根 openspec 的 `make-meta-fleet-a-real-field` 在壹座实现：把「内部元团队」从部署配置 `FLEET_META_IDS` 变成舰队记录上的真实字段 `internal`。本仓 `agent-fleet-core` 定义 Fleet 对象的字段契约，但没有声明该字段；读面/写面已经落地，spec 跟不上实现。

## What Changes

在 `agent-fleet-core` 加一条 delta：Fleet 记录携带 `internal` 布尔标记（默认 false），仅管理员可写，读面透传并标注判定来源（`record`/`config`/null）。

## Capabilities

### Modified Capabilities

- `agent-fleet-core`：Fleet 一等对象增 `internal` 字段与判定来源可辨要求。

## Impact

- spec-only delta；实现已在 `server/routes/fleets-db.js` + `server/routes/fleets.js` + `server.js`。
