# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/investment-readonly-guard.js`：只读访问守卫 `createReadOnlyGuard`（`SCHEMA=investment-readonly-guard/1`，拒绝回执 `investment-readonly-denial/1`）——授权缺省只读（`scope=read`, `write_authorized=false`），仅显式单独写授权（`{scope:"write"}` 或 `{write_authorized:true}`，可带 `authorization_id`）放行写入；`classifyTool` 优先读 MCP `tools/list` annotations（`readOnlyHint=true` 且非 `destructiveHint=true` 才是读），缺 annotations 用实测 26 个只读工具集合兜底，未知工具 fail-closed 按写处理；`callTool` 只读透传并标 `read_only:true`/`write_side_effects:false`，写工具在调用 `invoke` 之前 403 `WRITE_REQUIRES_AUTHORIZATION` + 提示「写入需要单独授权」+ `response_text` + `receipt_date` + `executed:false`/`upstream_called:false`/`side_effects.wrote:false`；`readSubscriptionStatus` 以读前后订阅状态快照证明 `state_unchanged`；`writeSubscription` 对 `alert_subscription.create/evaluate/retry` 拒绝只读凭证；`listDenials` 按日期/动作/工具/错误码检索带日期拒绝回执
- [x] 1.2 新增 `lib/investment-readonly-subscriptions.js`：守卫自带最小告警订阅状态存储 `createReadonlySubscriptionService`（`SCHEMA=investment-readonly-subscriptions/1`，不依赖未合并的并行包）——`subscribe` 校验系列并写订阅状态；`evaluate` / `retryDelivery` 为写；`status` / `list` / `deliveryLog` 纯读不改状态；非法入参抛具名 `ReadonlySubscriptionValidationError`（`INVALID_SERIES` / `INVALID_RULE` / `INVALID_CHANNELS` / `INVALID_OBSERVATION`）
- [x] 1.3 新增 `server/routes/investment-readonly-guard.js` 并在 `server.js` 最小注册（1 条 import + 1 次 `registerInvestmentReadonlyGuardRoutes(ctx)`）：`GET /api/investment-research/readonly-guard/policy`、`POST /tools/call`、`GET /alert-subscriptions/status`、`POST /alert-subscriptions` / `/evaluate` / `/retry`、`GET /denials`；非法工具名 400 `INVALID_TOOL`，缺执行器 503 `TOOL_INVOKER_UNAVAILABLE`，订阅校验错误保持 400 具名 `error.code`
- [x] 1.4 新增 `lib/investment-readonly-guard.test.mjs`、`lib/investment-readonly-subscriptions.test.mjs`、`server/routes/investment-readonly-guard.test.js`（共 17 条测试：分类/授权缺省只读/写工具不触达上游/写授权对照/读状态快照无副作用/写拒绝回执/REST policy 与 403/503/400）
- [x] 1.5 新增 `scripts/capture-investment-research-readonly-write-guard.mjs` 并生成 2026-12-29 带日期回执 `receipts/readonly-write-guard-2026-12-29.json`（386 个系列 / observations 320 个 / 目标 `astock:000001_close@2026-11-18` / 单独写授权订阅 `sub_10f331ad832d42ff` / 3 条 403 拒绝，操作者 key 不落盘）
- [x] 1.6 在 `scripts/test-investment-research-stories.mjs` 新增 `us-inv-readonly-write-guard.acc-inv-ro-1` / `acc-inv-ro-2` 场景判据（回执结构断言 + 真实现 lib+REST 复跑 + 负例自证；回执路径兼容活跃区与 archive 归档区）
- [x] 1.7 新增 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）与 `specs/investment-research-readonly-write-guard/spec.md`（3 条 Requirement 分别对应 3 个场景，满足 openspec strict 长度约束）；在 `product-blueprints/investment-research.yaml` 为 `us-inv-readonly-write-guard` 登记 `links.changes: [investment-research-readonly-write-guard]`（蓝图 version 8→9 追加 history v9，故事正文与 `status: draft` 不变）

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs investment-research-readonly-write-guard` → `investment-research-readonly-write-guard: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.2 `node scripts/test-investment-research-stories.mjs --story us-inv-readonly-write-guard --scenario acc-inv-ro-1` → `pass us-inv-readonly-write-guard.acc-inv-ro-1`（exit 0）
- [x] 2.3 `node scripts/test-investment-research-stories.mjs --story us-inv-readonly-write-guard --scenario acc-inv-ro-2` → `pass us-inv-readonly-write-guard.acc-inv-ro-2`（exit 0）
- [x] 2.4 `node --test lib/investment-readonly-guard.test.mjs lib/investment-readonly-subscriptions.test.mjs server/routes/investment-readonly-guard.test.js` → tests 17 / pass 17 / fail 0（exit 0）
- [x] 2.5 `node scripts/test-investment-research-stories.mjs --all` → investment-research 全部 14 条场景 pass（exit 0）
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` → `product-blueprints/investment-research.yaml: OK — 10 story(ies), version 9`（exit 0）
- [x] 2.7 `openspec validate investment-research-readonly-write-guard --strict` → `Change 'investment-research-readonly-write-guard' is valid`（exit 0）
- [x] 2.8 `openspec archive investment-research-readonly-write-guard --yes --json` → 归档为 `openspec/changes/archive/2026-12-29-investment-research-readonly-write-guard/`，规格增量合并进 `openspec/specs/investment-research-readonly-write-guard/spec.md`；归档后复跑 2.2 / 2.3 / 2.4 仍通过，`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 不修改外部 `fd-daas-mcp` 服务、不向其发送真实写调用：MCP 写工具拒绝示例 `alerts_create_alert_rule` 由平台守卫在调用上游前挡下（`upstream_called=false`、`upstream_calls_delta=0`），不是上游服务端写拒绝回执；操作者 MCP key 仅用于回执采集的只读 `alerts_list_series` 调用且不落盘
- [x] 3.2 订阅新建/评估的拒绝回执来自本仓真实载体（守卫 lib + 真实 loopback HTTP 路由 + 守卫自带最小告警订阅状态存储），不是 faq 散文
- [x] 3.3 不改 `product-blueprints/*.yaml` 故事正文与验收场景、不改历史归档；故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）
- [x] 3.4 未修改 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`（基线已因其他已合并包漂移，本包不扩大冲突面）

## Workflow follow-up

- 归档时按流程把 `specs/investment-research-readonly-write-guard/spec.md` 合并进 `openspec/specs/investment-research-readonly-write-guard/spec.md`。
- `product-blueprints/investment-research.yaml` 的 `us-inv-readonly-write-guard` `status` 保持 `draft`，由 Tide gate/verdict 按场景证据结算。