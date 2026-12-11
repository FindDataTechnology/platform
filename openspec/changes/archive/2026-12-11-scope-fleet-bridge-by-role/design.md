# scope-fleet-bridge-by-role — Design

## Context

- `fleet-bridge-rows.js` 造 `fleet` + `fleet-architect` 两组桥行；`manager.js #withFleetBridge` 在 descriptor 行之后追加，不经过 `resources.mcpTools` 裁剪。
- `fleet-architect` 含 `fleet_apply`/`fleet_draft`，这是编制写入口；当前所有 ACP 成员都能拿。
- dsh 路径的 `member-<preset>/mcp.patch.yml` 由 `fleet-tool-face-composition` 组合，已有逐 preset 裁剪；ACP 需要同语义。

## Decisions

### D1 桥行构造接受“允许工具”而不是整组

`fleet-bridge-rows.js` 的入口增加 `allowedTools`（或 `toolFace`）参数；没有该参数时保持旧整组行为（兼容既有部署）。`manager.js` 传入成员的 `effectiveMcpTools`，桥行只保留白名单内的 tool。

### D2 默认拒绝舰队编制写

即使 pack 没声明，桥行也不默认给 `fleet_apply`/`fleet_draft`：这两个工具只在 conductor 的显式白名单里出现。默认集合按角色给：worker/reviewer/verifier = report/escalate；steward = report/escalate/decision；conductor = report/escalate/dispatch/decision + architect 只读三件。

### D3 与 dsh 同源

桥行的“来源”仍是同一构造函数；裁剪规则放在构造之后、下发之前，dsh 与 ACP 共用同一个 `allowedTools` 计算面（dsh 走 member patch，ACP 走 bridge filter）。不复制第二份角色表到 ACP。

### D4 缺席可观测

裁剪结果为空或部分为空时，写一条桥状态记录（沿用 `fleet-bridge-observability` / `fleet-bridge-run-snapshot` 字段），说明 `trimmed=tool_names` 或 `reason=not_in_face`；不静默少行。

## Risks / Trade-offs

- [旧部署没有 `resources.mcpTools`] → 默认角色集合兜底；conductor 仍能派发，worker 仍能报数；不会因为缺声明把桥行全裁光。
- [dsh 与 ACP 规则漂移] → 同一 `allowedTools` 计算函数 + 一组 dsh/ACP 对照测试。
- [public-facing] → 既有 public-facing 排除先执行，再执行逐岗裁剪；顺序不能反。
