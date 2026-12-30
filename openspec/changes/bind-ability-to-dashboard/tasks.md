# Tasks

## 1. ability 界面声明

- [ ] 1.1 `packages/facet-kernel/src/ability.js` canonical manifest 接受可选 `surfaces` / `widgets` / `actions`
- [ ] 1.2 四个校验错误码：`ABILITY_SURFACE_UNKNOWN` / `ABILITY_WIDGET_TYPE_UNKNOWN` / `ABILITY_GATE_UNKNOWN` / `ABILITY_OP_UNRESOLVED`（发布门禁，fail-closed）
- [ ] 1.3 `lib/ability-store.js` 发布路径接入校验；`facet/ability-routes.js` 读面透出声明；目录 summary 增 `abilities_with_interface`
- [ ] 1.4 单测：合法声明通过、四类非法各拒一条、64 条既有 manifest 重发不变

## 2. 看板动作进裁决

- [ ] 2.1 `lib/rbac-decision.js` 动作枚举增 `dashboard.read/run/update_self/publish/evaluate`（未知仍 fail-closed）
- [ ] 2.2 看板读面与动作路由在业务逻辑前调用裁决；403 带 `decisionId` 并写 `rbac_decisions`
- [ ] 2.3 单测：deny 优先、有读无跑、未知 action 三条

## 3. 取数与动作留痕

- [ ] 3.1 PG 迁移：`ability_call_events`（trace_id / ability_id / op / dashboard_id / widget_id / subject / status / error_code / duration_ms / at）
- [ ] 3.2 `lib/ability-call-store.js` + `POST /api/ability-calls`（subject 取自已认证身份，跨主体伪造拒绝）+ `GET /api/ability-calls/stats`
- [ ] 3.3 单测：一次取数一行、成功失败分别计数、跨主体伪造被拒

## 4. 验证（交付前必跑）

- [ ] 4.1 `node --test packages/facet-kernel/src/ability.test.js` 与 ability/rbac/calls 三组单测全绿
- [ ] 4.2 本机 `/api/ability-catalog` 读到 `abilities_with_interface` 字段，且在至少 12 条 ability 上补声明后计数正确
- [ ] 4.3 `openspec validate bind-ability-to-dashboard --strict` exit 0
