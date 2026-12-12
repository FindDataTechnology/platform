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
