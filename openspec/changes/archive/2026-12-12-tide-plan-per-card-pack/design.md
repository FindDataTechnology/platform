# 设计：tide-plan-per-card-pack

## 决策 1：卡级字段走 card.source.tide，与 kind/role/needs 同族

`tide-run-backlog.mjs` 已有先例：`card.source.tide[TIDE_CARD_KIND_FIELD] = spec.kind`（`:543` 附近）。pack/agent 走同一处：解析 tasks.yaml 卡时把 `pack`/`agent` 写进 `card.source.tide`，`registerTideCard` 读回 `task_ledger.card`（JSON 列），派发时 `taskCardPackOf(task)` 取值。

- 缺省语义：卡级 `pack` 缺省 ⇒ 回落 run 级 `--pack`（保留现行为逐字节一致）；`--pack` 也缺省 ⇒ 现有 ROLE_PACK_DEFAULT 逻辑不动。
- `agent` 同理：卡级缺省 ⇒ 回落 run 级 `--agent`。
- 校验：`server/tide-task-plan.js` 的 tasks.yaml schema 加两个可选字段（字符串、非空），形状错才红；**pack 存在性不在这里校验**（运行时 `facetChatArgs` 会报错，且 plan 校验器不该读网络/磁盘）。

## 决策 2：派发点按卡取值，`facetChatArgs` 已是参数

`scripts/tide.mjs` 的 `facetChatArgs({ packRef, agentId })` 已是参数化接口——只需 `dispatchTask` 调用链把按卡的值传进去：

```
dispatchTask({ ..., packRef: taskCardPackOf(task) ?? runPackRef, agentId: taskCardAgentOf(task) ?? runAgentId })
```

`tide-run-backlog.mjs` 的 `built[]` 每项本来就带 `card`，加两个读取函数即可。

## 决策 3：G5（list 读面 role）同源修

`tide list --json` 的卡面投影（`scripts/tide.mjs` 的 list 输出映射）读 `taskRoleOf(task)`——与 `tide show` 的事件读面（`task.claimed` 的 `detail.role`）同源。一行修，加进同一实施卡。

## 决策 4：不做的（非目标）

- 不改 wave 的 open-wave guard（b7 的第三证据坐标只是引用它说明「拆波必然」，G1 解决的是「同波内多 pack」而非「并行波」）。
- 不改 closed ROLE 集合（G3「构造岗一等公民」是独立 change，排在 G1 后）。

## 风险

- `card.source.tide` 是 JSON 列内嵌，加字段不需迁移（旧行缺字段读回 null）。
- 现有测试对 tasks.yaml 的校验是严格模式：加可选字段不能破坏既有 fixture（全部 fixture 不写 pack/agent，行为不变）。

## 验收

- fixture tasks.yaml 两卡各绑不同 pack → 派发后两卡 `card.source.tide.pack` 各自正确（单测）。
- `tide list --wave <id> --json` 的 role 字段非 null（单测）。
- 全量受影响测试红绿对照。
