---
lane: deep
stories:
  - us-ability-interface-decl
  - us-dashboard-action-rbac
  - us-widget-ability-trace
---

# Change: bind-ability-to-dashboard

## Why

`/api/ability-catalog` 今天有 17 domains / 29 packs / 64 abilities / 64 bindings，但 ability 的字段只有
`id/label/description/packId/audience/skills/toolkits/domainIds`——**64 条里 0 条携带任何界面声明**。
界面侧也没有第二套事实：看板不知道哪条能力供数，按钮不知道要什么权限，没人知道某块看板被谁跑过几次。
于是"基于 ability 层调整交互"没有落点。

本 change 只补能力侧的界面出口与看板侧的裁决/留痕，属于纯服务端与契约工作，不依赖前端渲染器。

## Stories

- us-ability-interface-decl
- us-dashboard-action-rbac
- us-widget-ability-trace

## Story scope

- `us-ability-interface-decl`：能力可声明 surfaces / widgets / actions，读面可读，非法声明拒发布
- `us-dashboard-action-rbac`：`dashboard.read` / `dashboard.run` / `update_self` / `publish` / `evaluate`
  落在同一个 `lib/rbac-decision.js` 裁决点，deny 优先、未知 fail-closed
- `us-widget-ability-trace`：每次取数与动作留痕（能力、op、trace id、耗时、状态），可按看板统计

## What changes

### 1. ability 的界面声明（可选、向后兼容）

ability manifest 增可选块（缺省 = 未声明，旧 ability 行为不变）：

```json
{ "surfaces": ["dashboard", "workbench"],
  "widgets": [{ "op": "bench.recall", "type": "metric", "unit": "%", "gate": "dashboard.read" }],
  "actions": ["bench.run"] }
```

校验（发布时 fail-closed，不写注册表）：

| 情况 | 错误码 |
|---|---|
| surface 不在 `workbench/dashboard/entry/object` | `ABILITY_SURFACE_UNKNOWN` |
| widget type 不在 8 类（含 metric/table） | `ABILITY_WIDGET_TYPE_UNKNOWN` |
| gate 不在五个 `dashboard.*` 动作集 | `ABILITY_GATE_UNKNOWN` |
| 声明的 op 在该 ability 的 ops 里不存在 | `ABILITY_OP_UNRESOLVED` |

`/api/ability-catalog` 与 `facet ability show` 读面透出该块；统计口径"有界面声明的 ability 数"进入目录 summary。

### 2. 看板动作进统一裁决点

`lib/rbac-decision.js` 的动作枚举增 `dashboard.read` / `dashboard.run` / `dashboard.update_self` /
`dashboard.publish` / `dashboard.evaluate`（纯函数，deny 优先、未知 fail-closed、策略不缓存）。
读面路由与动作路由在进入业务逻辑前统一调用；拒绝返回 403 + `decisionId`，并写 `rbac_decisions`
一条（含 subject / action / resource / verdict / reason）。

### 3. 取数与动作留痕

新增 `ability_call_events`（共享 5432 的 facet 库）：

| 列 | 说明 |
|---|---|
| `trace_id` | 一次 widget 取数或一次动作 |
| `ability_id` / `op` | 绑定的能力与操作 |
| `dashboard_id` / `widget_id` | 来源看板与控件（可空） |
| `subject` | 调用主体 |
| `status` / `error_code` / `duration_ms` | 结果 |
| `at` | 时间 |

写入口 `POST /api/ability-calls`（需要与事件对应的 gate，例如取数 `dashboard.read`、动作 `dashboard.run`；
跨主体伪造被拒）；读面 `GET /api/ability-calls/stats?dashboardId=` 返回成功/失败计数。
不引入新队列，走现有 PG store 封装。

## Impact

- 代码：`packages/facet-kernel/src/ability.js`（manifest 校验）、`lib/ability-store.js`（发布门禁）、
  `lib/rbac-decision.js`、`facet/ability-routes.js`、新增 `lib/ability-call-store.js` 与路由、PG 迁移一条。
- 不修改：既有 ability 的定义与版本（只加可选字段）、看板生成器（下一批处理）。
- 与其他批次无代码冲突：本批只动服务端与契约，可与 `add-surface-contract` 并行。
- 验收：`node --test`（ability manifest / rbac / calls）、`/api/ability-catalog` summary 计数、一条 403 决策记录。
