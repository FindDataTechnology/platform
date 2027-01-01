# 槽位总量归 FACET：本机总额度，Tide 领取

- [x] 在 `packages/facet-runtime/src/slot-pool.js` 增加本机总量能力：`hardwareSlotCeiling` / `hostSlotTotal` / `allocateSlotCapacity`
- [x] `facet workstream tick` 改成从本机总量领额度，领不到返回 `slot_budget_exhausted`
- [x] supervisor 起 runner 时按剩余额度发 capacity（同一 tick 内不重复发同一份空闲）
- [x] 同一 workstream 的 refill 收敛到 `maxSlots` 之内，supervisor 重启后沿用 run 记录的 capacity
- [x] 新增 `facet slots show|leases [--json]` 可见面，并在 `facet/cli/facet.js` 注册
- [x] `test/slot-budget.test.mjs` 覆盖上限换算、优先级、Σ 不超总量、超配识别
- [x] 真实机器跑 `facet slots show` 与隔离目录下的阻断/放行两次端到端验证
- [ ] 把改造后的 FACET runtime 发布/安装到本机（当前现场仍是旧 runtime，闸门要等这次发布后才会在自驱泵上生效）
- [ ] 发布后观察 24 小时：现场会话数应稳定 ≤ 本机总量，`facet slots show` 的「超配」应长期为 0
- [ ] 归档本 change（自驱泵按实际运行结果收尾）
