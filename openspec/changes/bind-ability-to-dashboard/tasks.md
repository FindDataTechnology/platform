# Tasks

## 1. ability 界面声明

- [x] 1.1 `packages/facet-kernel/src/ability.js` canonical manifest 接受可选 `surfaces` / `widgets` / `actions`（+ `ops` 作为 op 解析源，`abilityInterfaceOf` 投影）
- [x] 1.2 四个校验错误码：`ABILITY_SURFACE_UNKNOWN` / `ABILITY_WIDGET_TYPE_UNKNOWN` / `ABILITY_GATE_UNKNOWN` / `ABILITY_OP_UNRESOLVED`（发布门禁，fail-closed；`validateAbilityManifest` → `publish` 同源生效）
- [x] 1.3 `lib/ability-store.js` 发布路径接入校验（已复用 `validateAbilityManifest`）；`facet/ability-routes.js` 读面原样带出声明；目录 summary 增 `abilities_with_interface`（实测 14/64）
- [x] 1.4 单测：合法声明通过、四类非法各拒一条、未声明界面的旧 manifest 行为不变（`ability.test.js` 6 条 + `test/ability-interface-catalog.test.mjs` 3 条）

## 2. 看板动作进裁决

- [x] 2.1 `lib/rbac-decision.js` 动作枚举增 `dashboard.read/run/update_self/publish/evaluate`（未知仍 fail-closed）
- [x] 2.2 `POST /api/dashboards/actions` 在业务逻辑前调用裁决；403 带 `decisionId` 并写 `rbac_decisions`（未见单独读面拦截改动）
- [x] 2.3 单测：deny 优先、有读无跑、未知 action 三条（+ 401 未认证不落库；`test/dashboard-rbac.test.mjs` 6 条）

## 3. 取数与动作留痕

- [x] 3.1 `ability_call_events` 建表（trace_id / ability_id / op / dashboard_id / widget_id / subject / status / error_code / duration_ms / at + 3 索引），随 store 首次写 `ensureSchema` 幂等建表（仓内无独立 migrations 目录，同 `rbac_decisions` 惯例）
- [x] 3.2 `lib/ability-call-store.js` + `POST /api/ability-calls`（subject 取自已认证身份，跨主体伪造拒绝并落 rejected 行）+ `GET /api/ability-calls/stats`（成功数用 `okCount`，包层 `ok:true`）
- [x] 3.3 单测：一次取数一行、成功失败分别计数、跨主体伪造被拒、gate 被拒、401（`test/ability-call-events.test.mjs` 7 条）

## 4. 验证（交付前必跑）

- [x] 4.1 `node --test packages/facet-kernel/src/ability.test.js` 与 ability/rbac/calls 三组单测全绿（20 + 3 + 6 + 7）
- [x] 4.2 本机 `/api/ability-catalog`（PORT=3199 实测 200）：`summary.abilities_with_interface = 14`、14 条 abilities 带 surfaces/ops/widgets/actions，`domains.json` 内 64 条中声明了 14 条
- [x] 4.3 `openspec validate bind-ability-to-dashboard --strict` → Change is valid
