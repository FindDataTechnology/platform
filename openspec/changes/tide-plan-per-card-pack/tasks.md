# 任务：tide-plan-per-card-pack

- [ ] 1.1 `server/tide-task-plan.js`：tasks.yaml schema 接受卡级 `pack`/`agent`（可选、非空字符串；形状错才红）— **verify**: 加两条 fixture（带/不带字段）跑 plan 校验，带字段的 fixture 解析出 pack/agent，旧 fixture 行为逐字节不变；`node --test server/tide-task-plan.test.js` 全绿
- [ ] 1.2 `scripts/tide-run-backlog.mjs`：解析卡时把 `pack`/`agent` 写进 `card.source.tide`（与 kind/role 同处）；`built[]` 项带出；`dispatchTask` 调用点按卡传 `packRef/agentId`（缺省回落 run 级）— **verify**: 新单测：fixture tasks.yaml 两卡绑不同 pack，`built` 两项的卡字段各自正确；`node --test scripts/tide.test.mjs` 全绿；dry-run 输出（TIDE_PLAN dump）含 pack 字段
- [ ] 1.3 G5 同源修：`scripts/tide.mjs` 的 `list --json` 卡面投影带出 `role`（读 `taskRoleOf` 同源字段）— **verify**: 新单测：造一条 role=hc-architect 的卡，`tide list --wave ... --json` 输出 role 非 null 且等于 claim 事件里的值
- [ ] 1.4 `openspec validate tide-plan-per-card-pack --strict` + 归档 — **verify**: 退出码 0

## 实施注意

- 卡级字段缺省时行为与现在**逐字节一致**（这是兼容性硬约束，不许在旧路径上加任何默认值改写）。
- `card.source.tide` 是 JSON 列内嵌，旧行缺字段读回 null，不需要迁移。
- b7 的实证坐标可复跑：`scripts/tide-run-backlog.mjs:150`（run 级 packRef）、`:817`（agentForTask 只选 agent）、wave open-guard（同 fleet 第二波 dry-run 报 already has an open wave）。
