# Proposal

## Why

「共享工作区」（`shared-agent-workspace`，已归档）的声明面落在**舰队**上：`{ root, members }`。`surface-shared-workspace-across-entries` 的 4.1 明确把这条声明放进**谦面**：

> 4.1 谦面 fleet 声明工作区（`facet/fleets-db.js` 加 `workspace {root,members}` 列 + create/land/update/read 全链；`fleets-routes.js` POST/PATCH/fleetDetail 透传）

而**运行域（壹座平台）的 `fleets` 表没有这一列**。已核：

- 平台 `server/routes/fleets-db.js` 的 `CREATE TABLE fleets` 只有 `id/name/owner_email/state/created_at/updated_at`（`:43-50`）；
- 它所有 `ALTER TABLE fleets ADD COLUMN`（`:131,139,233,357,376-388,415,426`）**没有 `workspace`**；
- 全文件 `grep workspace`（排除 `workspace_claim` / `shared_workspace` / `workspace_quota`）**零命中**。

所以这条声明的实际能力是**只有谦面能写、没有任何宿主能读着它去落盘**：

- 谦面的 `POST/PATCH /api/fleets` 收 `workspace` 并落库（`facet/fleets-routes.js:483,610-611`）；
- 运行域的舰队读面/驾驶舱/desired 通道里没有它；
- `agent-runner/compose.js:816-830` 认的是 `entry.metadata.workspace.shared`（来自**部署描述符**的 `serving.workspace.shared`，`lib/agent-serving.js:504-510`），而那条通路由**部署者逐 agent** 声明，与"舰队级共享盘"是两回事；
- 于是「主人给自己这支团队指定一块共享盘、团队所有成员在上面协同」这件事，**只完成到"谦面的库里存了一条 JSON"**。

更麻烦的是它造成**两宿主不一致**：`facet-fleet-plane` 要求「同一舰队的组织事实（岗位、节奏、槽位键、编排边）在两个宿主上 SHALL 逐字段一致」——`workspace` 是组织事实（盘地址 + 成员集），但只有谦面有。从谦面铸队/改工作区后，运行域完全不知道。

而归档 tasks 自己记下了这条："**cell cwd 真落地**留作 converge 接线（后续，数据已可拉取）"、"运行时落盘属 agent-runner 收敛环，声明层已就绪"。也就是说：声明层做完了，**收敛环从未接线**，而这条声明在运行域连存储都没有。

## What Changes

- **运行域接管这条声明的存储与读面**：平台 `fleets` 增加 `workspace` 列（`{root, members}`），既有 create/update/读面链路透传；与谦面同形。
- **两宿主同源**：从供给域铸队（`facet` → 运行域 `from-template` / 平台 `from-pack`）时，`workspace` 声明 SHALL 随模板/铸队请求落到运行域；MUST NOT 只留在谦面。
- **收敛环接线**：运行域在解析某岗位的部署/组合时，SHALL 把该舰队声明的 `workspace` 转成运行时的共享盘（`descriptor.workspace.shared = {root, tenant, unit}`），使 `agent-runner/compose.js` 的既有 sharedWorkspace 分支真正被驱动；MUST NOT 要求部署者再逐 agent 声明一遍。
- **冲突与优先级明确**：若某 agent 的 `serving.workspace.shared` 与所属舰队的 `workspace` 同时声明且不一致，SHALL 明确谁赢（建议：更具体的 agent 级胜，并在读面标注被覆盖），MUST NOT 静默二选一。
- **判据**：一条"舰队声明 workspace → 该舰队某岗的 spawn 组合里 `dataDir` 等于声明盘根"的真机或组合级测试；一条"谦面铸队带 workspace → 运行域读面读到同一值"。

## Capabilities

### New Capabilities

- `fleet-workspace-convergence`：舰队级共享盘声明必须在两个宿主可存可读、随铸队传递、并被运行时的组合环真正消费（而不是只停在供给域的库里）。

### Modified Capabilities

无（跨仓提案；`shared-agent-workspace` / `facet-fleet-plane` 分别在根 openspec 与 paas 自有，delta 随实现提交，见 tasks 5.1）。

## Impact

- `paas/server/routes/fleets-db.js`：`fleets` 加 `workspace` 列；create/update/读面。
- `paas/server/routes/fleets.js`：`from-template` 接收并落库；detail 透传。
- `paas/lib/agent-serving.js`：组合时把 fleet workspace 合进 `descriptor.workspace.shared`。
- `paas/facet/fleets-routes.js`：铸队/`from-pack` 时把 `workspace` 带给运行域（若走跨域）。
- `fd-workspace-mcp` / `WORKSPACE_SERVICE_URL`：无改（契约已存在）。
- 测试：组合级 + 跨域铸队。

**Non-goals**：不改 POSIX 认领协议；不改机器详情的 claims 观测；不要求谦面自己落盘（谦面只组织）。