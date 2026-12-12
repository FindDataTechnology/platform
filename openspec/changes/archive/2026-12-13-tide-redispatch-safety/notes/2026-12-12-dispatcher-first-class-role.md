# dispatcher 一等岗位（用户 12-12 硬定性，协调岗事实输入，非提案）

## 用户定性（原文转述，7e 转达）

「**我们不可能存在一个不是智能体的岗位**」——dispatcher/协调循环必须是一等 tide
agent 岗位；当前「一个 harness 会话人肉协调（finddata-88 手演派发）」形态不可接受。
这不再是优化项，是硬要求。

## 事实（本机实测 12-12 16:30）

1. **agent 已在编制里**：`fleet-packs/tide/tide-coding-roles` 的 manifest 列 6 个
   agent：tide-dispatch / tide-proposer / tide-implementer / tide-reviewer /
   tide-verifier / tide-steward。tide-dispatch 职责原文「开波次、对账分簇、派发实施包
   并执法 WIP 上限」。
2. **机制面不认它**：`scripts/tide-run-backlog.mjs:1416` 的 ROLE_AGENTS 只有
   implementer/verifier/reviewer/steward 四键；`--role dispatcher` 直接 exit 2。
   同样 `--role proposer` 也不存在——提案岗同样只能人肉驱动。
3. **协调循环没有任何 tide 命令承载**：「读看板 → 按故事缺口排序 → 派卡 → 收账 →
   汇报」目前只存在于协调会话的 shell 脚本里（lane-batch3.sh / steward-queue.sh，
   都在 /tmp，随会话消亡）。这是「流程本身才是产品」的第 6 次未被机制化的实例。
4. 相关既有机制：tide watch（lane 结束事件流）、blueprint board（故事缺口读面）、
   role-product-probe（岗位产物表，加一行即可纳入 dispatcher 产物）、
   session budget（WIP 闸）。
5. 7e 提供的最小落法（供提案岗取舍）：
   - ROLE_AGENTS 加 dispatcher/proposer 两键；
   - 新动词 `tide drive [--dry-run]`：输入 board gaps + 台账，输出派发计划
     （dry-run）或真开 lane + 报告写 task_events；受 WIP/预算闸约束；
   - dispatcher 的岗位产物 = wave 行 + 报告事件，加进 ROLE_PRODUCT_PROBES 一行；
   - 验收：dry-run 计划与人工对照一致（用真实 backlog 状态对拍）；开 lane 后
     台账出现 wave；报告落 task_events；负例=已归档 change 不得出现在计划里。

## 判据建议（criterion-must-fire 纪律）

- 正例：造 3 张 ready 卡（其一等外部 ci、其一已归档）→ dry-run 计划恰好派可推进
  的那 1 张，且「已归档」「等 ci」出现在 skip 理由里。
- 负例：空 backlog → 计划为空且报告「无活可派」而不是静默。
- 与人工对拍：同一时刻人工盘点清单与 dry-run 输出逐卡一致。

## 终极判据（7e 补充，12-12 16:40）：会话亡，调度不死

dispatcher 的价值判据不是「manifest 里有个 agent」，而是：dispatcher 以 lane 形式
跑起来后，**杀掉发起它的会话**（SIGKILL 协调会话/关闭终端），下一轮 drive 照常出
计划并开 lane。成立 = 真机制；不成立 = 换了个马甲的人肉。

验收形态建议：
1. 由 dispatcher lane（非协调会话）用 `tide drive` 开一波；
2. `kill -9` 发起会话及其所有子进程（watchdog 除外——那是它的存活面）；
3. 观察 2 个周期：台账出现新 wave 行、派发计划事件继续落 task_events；
4. 负例：dispatcher lane 自身的会话预算耗尽/被 WIP 闸拒时，drive 输出如实拒因
   而不是静默退出。

## 实测（12-12 16:45）：调度平面已迁 launchd，「会话亡调度不死」成立

协调岗已把三个调度脚本从 /tmp（会话附属）迁到 `~/.facet/dispatch/` 并由 launchd
`cloud.finddata.tide-dispatch`（KeepAlive=true）托管：

```
kill -9 <launcher-pid>          # 模拟协调会话死亡
→ 8 秒后 launchctl state=spawn scheduled → running，新 pid 拉起
→ 三个看门狗（lane-pool / steward-queue / archived-recover）自动重挂
```

这是 dispatcher 一等岗位落地前的**过渡形态**：调度不死已经成立，但派什么仍由
写死的 CHANGES 列表决定（不会读板/判断）。dispatcher change 要做的是把「launcher
里写死的列表」换成「dispatcher lane 每轮读 board gaps 出计划」。
机器重启也已覆盖（RunAtLoad=true）。

## 两岗联动（7e 修正，12-12 17:00）：缺的不是「读 board」而是「board 缺口→立卡」

tide drive 的 14 条 skip 里 13 条理由是「no non-merge work pending (steward/CI
owns the rest)」——决策规则是代码化的（每条 skip 带理由），但 board 上真实的活
（ac-oct-1 声明、tpo 3.4/3.5、career/tide links 回填）不出现，原因是**它们没有
可派的卡**。所以闭环缺的是 proposer 环：

1. dispatcher 读 board（blueprint board 已是可读接口）+ 台账 pool；
2. 「board 有缺口 ∧ pool 无对应卡」→ 输出提案建议清单（dry-run 可读面）；
3. proposer lane 接单立卡（change skeleton + tasks.yaml）；
4. 下一轮 drive 自然派发这些新卡。

岗位边界：dispatcher 不手伸立卡，只产建议清单；proposer 不只写文字，必须交
可派发的卡（tasks.yaml）。联动的台账事件：drive 的建议清单落
`drive.proposal_suggestions` 事件，proposer 回合的产物=新 change 目录。

## 死亡测试实录（12-12 16:48:56）

```
16:48:48 基线 waves=1531 events=4221
16:48:56 kill -9 launcher（协调会话+调度平面全灭）
16:49:27 launchd 重启（runs=2，31 秒内）——期间无任何协调会话
台账 events 4221→4225：drive 周期照常跑、照常记账
```
「会话亡，调度不死」成立。负例（闸拒）由 drive 的 budget 拒绝路径覆盖
（早前实测：max-live-sessions 拒且卡留 offered）。

## 满载四断点（用户 19:00 点破，当日修复）

1. drive 无 in-flight 守卫：同 change 每 4 分钟重派，新 lane 撞 open wave 秒死
   （flotilla 8 次实证）→ planned 前查 running/claimed + pgrep。
2. 固定 fleet 名：死 lane 的 open wave 永久堵后续 → fleet 名加时间戳。
3. F36 盲区：ACP initialize 30s 超时不在重试正则 → 已补。
4. G12 家族：lane worktree 钉旧 commit 跑旧代码（F36 修复在 main 而 lane 仍死）
   → drive 起跑前 ff 到 origin/integrate/tide。
效果：修复前 1 张在跑/8 次撞墙 → 修复后 7 张在跑/20 分钟 1 张 failed（还是归档
change 等恢复的旧卡）。

## backlog（b7 19:10 前瞻）：drive max-live 与环境级连败联动降载

现在 7 lane 是 8GB 机的硬天花板；下次 ACP 握手抖动若同时打死 7 条，F36 重试会
一起重试放大负载。dispatcher design 应加：环境级失败率超阈值 → 本轮 max-live
自动减半（+冷却），恢复后回升。
