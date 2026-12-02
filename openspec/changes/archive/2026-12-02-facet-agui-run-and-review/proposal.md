# Proposal

## Why

谦面的舰队平面（`facet-fleet-plane`）把「组织面」做成了真数据（落成、编队、节奏、KPI、边），但运行态是**断的**：待拍板恒空、回合/流/执行状态全无，答复决策只写一条本地行、启停只改本地 `state`——spec 承诺的「启停状态」与「决策项的呈现与答复」在运行域从未生效。仓库里已经有三条成熟协议把这段接通：AG-UI（agent→前端事件流，含 `interrupt`→审批→resume，已在 `gateway/zhiyu`、law-bench、ERP 跑通）、A2A（agent 编制与服务，已有 card/health/task-handle 三件套、模板已支持 `existing-a2a` 成员）、以及 plannotator 式锚点评审（二值 approve/reject 太粗，需逐条锚定回喂）。本变更不再自造写回端点，而是**让谦面成为运行域的 AG-UI 客户端 + A2A 编制读面 + 锚点评审面**，把「只管不跑」补成「能看、能答、能管，但仍不跑」。

## What Changes

- **AG-UI 运行流（只读 live）**：谦面舰队详情经运行域订阅 AG-UI 事件流，把多成员 run（`RUN_STARTED`/`TEXT_MESSAGE_CONTENT`/`TOOL_CALL_*`/`RUN_FINISHED`/`RUN_ERROR`）汇成一条舰队级视图（fan-in），与既有 ConsoleView 的持久块并存：流是瞬时（seq-less、不持久），决策/KPI 仍是快照块。
- **interrupt → 答复 → resume（受控写回，唯一的写）**：运行域把「等待主人裁决」表达为 AG-UI `RUN_FINISHED` 的 `outcome.type==="interrupt"`；谦面把审批载荷落成持久决策项，主人答复后经 AG-UI resume（不是自造 control 端点）送回运行域续跑。写面只此一条：**答复决策 / 启停**，复用运行域既有决策状态机与 `start`/`pause` 语义。
- **A2A 编制读面**：舰队详情的成员投影暴露外部 A2A 成员的身份（agent card）与健康新鲜度（`a2a-agent-health` 口径）；陈旧健康 MUST 标为未知，不得呈现为当前在线。模板侧 `existing-a2a` 成员可被选中/呈现（接线，不新造协议）。
- **锚点评审（借 plannotator 模型）**：决策/提案的答复可携带**结构化锚点批注**（选中原文 + 逐条评论），随答复一次回喂 agent 的下一回合；二值/选项裁决保留为最简路径。不引入编码 agent 那套 review UI。
- **诚实降级三态（沿用 run-readout 纪律）**：在线才有 live 流；运行域不可达 → live 流 `absent` + 原因，回落只读快照；无 pack 的手动队 → 「未接入运行域」，答复/启停入口不出现。

## Capabilities

### New Capabilities
- `facet-run-interaction`: 谦面作为运行域 AG-UI 客户端的在线交互契约——舰队级 AG-UI fan-in、interrupt→持久决策→resume 的受控写回（仅答复/启停）、锚点评审回喂、诚实三态降级与只读/写边界。

### Modified Capabilities
- `facet-fleet-plane`: 「谦面只组织，不执行」升级为「不跑但可操作」——接入执行方时，谦面 MAY 经标准协议（AG-UI interrupt/resume）转达主人对决策的答复与启停，但 MUST NOT 自行派发回合、MUST NOT 持有执行进程、MUST NOT 产生 agent 输出；「决策项的呈现与答复」从本地行升级为运行域真源的可答；编制 SHALL 可含外部 A2A 成员并只读呈现其身份与健康。

## Impact

- **代码（接线为主）**：`facet/fleets-routes.js`（`buildFleetConsoleView` 合并 AG-UI 流块；决策答复走 resume 而非本地 `answerDecision`）；新增 `facet/agui-run-client.js`（订阅/解析 AG-UI 事件、interrupt 载荷、resume；超时/重连/失败分类）；`facet/a2a-members.js` 或复用 registry 读面（成员 card/health 只读）；`web/src/components/console/ConsoleBody*`（live 流块 + 锚点评审槽，复用既有渲染）；`gateway/zhiyu/agui-room-bridge.js` 的事件翻译与审批载荷可复用为参考实现，不复制第二套语义。
- **复用/依赖**：AG-UI 协议（`@ag-ui/core` 事件模型）；`gateway/zhiyu` 的 `translateAguiEvent`/`approvalFromEvent`、`/agui/approve` resume 范式；A2A `a2a-agent-health`/`a2a-backend-addressing`/`a2a-task-handle` 规格；运行域既有 `/:id/decisions/:itemId/:op`、`/:id/start`、成员 pause 语义。
- **前置/时序**：本变更承接在途 `facet-fleet-run-readout` 的只读回映缝（`(owner,pack)` 关联 + ConsoleViewModel）；两者须按顺序落地（run-readout 先，本变更把同一客户端从「快照拉取」扩展到「流 + 受控写」）。`facet-fleet-plane` 的「壹座全停仍可读」契约不破坏：离线自动降级到组织面与快照。
- **不做（非目标）**：不自造第二套写回端点；不派发任意回合（`execute-now`/手动 dispatch 不在此集）；不做组织面跨域同步（谦面编队仍是实例本地投影）；不搬 plannotator 的 coding-review UI；不引入第二个 AG-UI 语义实现（复用 gateway 翻译层）。
- **风险**：AG-UI 1.0 刚冻结、仓内既有 0.x 用法，版本口径须在 design 钉死；「两库分离、壹座可停」与「流依赖在线」必须分档，不得因 live 流把离线可读性拖下水。
