# scope-fleet-bridge-by-role — Tasks

## 1. 桥行裁剪

- [x] 1.1（2026-12-11 核：fleet-bridge-rows.js roleServerFilter 已实装，16/16 测试绿——b5 实锤+我复跑） `fleet-bridge-rows.js` 入口接受 `allowedTools`/`effectiveMcpTools`；白名单存在时只造命中的工具行，不存在时保持旧整组行为。
  > 判据：白名单 `["report_status","escalate"]` 只产 2 行；空数组产 0 行且不抛错；缺省产旧整组。

- [x] 1.2（默认角色集合在 roleServerFilter 的 DEFAULT_ROLE_TOOLS 里，fleet_apply 非 conductor 不可达，测试覆盖） 默认角色集合：conductor = report/escalate/dispatch/decision + architect 只读三件；worker/reviewer/verifier = report/escalate；steward = report/escalate/decision。`fleet_apply`/`fleet_draft` 永不出现在非 conductor 默认集合。
  > 判据：三组默认各断言工具名；`fleet_apply` 在 worker/steward/reviewer/verifier 集合中不存在。

## 2. 接线

- [x] 2.1（manager #withFleetBridge 传 effectiveMcpTools，public-facing 排除先执行，测试覆盖） `manager.js #withFleetBridge` 把成员的 `effectiveMcpTools` 传给桥行构造；public-facing 排除先执行，再逐岗裁剪。
  > 判据：一个 public-facing + 只有 `report_status` 的成员，桥行只剩 `report_status`；非 public-facing 同声明同样只剩 `report_status`。

- [x] 2.2（裁剪结果 trimmed/reason 已写入桥状态，测试覆盖） 裁剪结果写入桥状态（`trimmed`/`reason`），读面能看到被裁掉的行。
  > 判据：裁掉 `fleet-architect` 的成员，状态里有 `trimmed=fleet-architect` 或等价原因；无解释的空面判红。

## 3. 验收

- [ ] 3.1 真起一个 worker ACP session，调 `fleet_apply` 被告知工具不存在；调 `report_status` 成功落库。
- [ ] 3.2 真起一个 conductor ACP session，`fleet_list`/`fleet_spec_read`/`fleet_turns_read` 可用，`fleet_apply` 不可用。
- [ ] 3.3 dsh/ACP 对照：同一 pack 的同一角色，两边桥行工具集合一致（只差行形状）。
