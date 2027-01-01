# 槽位总量归 FACET：本机总额度，Tide 领取

- [x] 在 `packages/facet-runtime/src/slot-pool.js` 增加本机总量能力：`hardwareSlotCeiling` / `hostSlotTotal` / `allocateSlotCapacity`
- [x] `facet workstream tick` 改成从本机总量领额度，领不到返回 `slot_budget_exhausted`
- [x] supervisor 起 runner 时按剩余额度发 capacity（同一 tick 内不重复发同一份空闲）
- [x] 同一 workstream 的 refill 收敛到 `maxSlots` 之内，supervisor 重启后沿用 run 记录的 capacity
- [x] 新增 `facet slots show|leases [--json]` 可见面，并在 `facet/cli/facet.js` 注册
- [x] `test/slot-budget.test.mjs` 覆盖上限换算、优先级、Σ 不超总量、超配识别
- [x] 真实机器跑 `facet slots show` 与隔离目录下的阻断/放行两次端到端验证
- [x] 把改造后的 FACET runtime 发布/安装到本机：`runtime/current` 已切到 `dc2319e557`（含本改造），自驱泵（pid 14239）已在新 release 上重启，`node ~/.facet/runtime/current/facet/cli/facet.js slots show` 输出本机总量 12 / 来源 hardware
- [ ] 发布后观察 24 小时：现场会话数应稳定 ≤ 本机总量，`facet slots show` 的「超配」应长期为 0（发布瞬间仍有切换前按 capacity=18 起来的旧 run 在跑，40 个会话要等它下一轮系统性暂停后由新代码按剩余额度重起才会收敛）
- [ ] 归档本 change（自驱泵按实际运行结果收尾）
- [x] 占用判定只认「有活着 runner 在带」的 run：`liveRunnerSprintIds` + supervisor `runningNow` + `facet slots show` 三处口径统一；孤儿 sprint 的 17 个陈旧 running 不再吃光本机额度
- [x] 新增用例：孤儿 sprint 的 running 不算占用（`test/slot-budget.test.mjs` 的 staleRuns 用例）、supervisor 不被孤儿假饱和拦住（`test/tide-sprint-supervisor.test.mjs` 的 dead orphan sprint 用例）、`liveRunnerSprintIds` 只认活 pid
