# Proposal

## Why

`pack-deeds-evidence` 的实绩读面已能呈现确定性验证，但没有任何「逐次验证结果」的写入口与存储——验证类实绩只能是空态。本变更补上一条真实链路：验证结果可被登记、可被读回、市场实绩面据此呈现，且登记的全是实际跑过的检查，平台不伪造。

## What Changes

- 新增 append-only 表 `pack_verification_runs`（pack、版本、kind、passed、total、source、evidence_ref、ran_at）。
- 新增服务凭据门内的内部写/读端点：`POST /api/packs/internal/verifications`、`GET /api/packs/internal/verifications/:id`。
- 市场实绩端点把最近若干条验证结果并入 `deriveDeeds` 的 `benchRuns`，成为「确定性验证」级实绩。
- 新增链探针 `scripts/probe-pack-verification.mjs`：写入一条真实结果并读回断言，四态退出。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `pack-deeds-evidence`: 新增「验证结果以逐次记录呈现」要求——读自 `pack_verification_runs`，携带来源与时间，登记需服务凭据，无记录则空态。

## Impact

- `gateway/packs.js`（表 + registry 方法 + 市场 deeds 读）、`gateway/packs-internal-routes.js`（写/读端点）、`scripts/test-packs-route-surface.mjs`（路由清单）、新增探针脚本。
- 不改运行时契约；无验证记录时市场实绩与现状一致（空态）。
