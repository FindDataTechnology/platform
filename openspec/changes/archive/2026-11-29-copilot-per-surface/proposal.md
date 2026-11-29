# Proposal

## Why

产品的两个复杂面——智语（房间、成员、回复上限、预算）与智能体团队（组织树、岗位、节奏）——都要求用户先学会一套表单才能开始，而 AI 恰好在这些面上最能省事：用户说「建一个法务三人小组，每周一早上汇报」，比在对话框里填七个字段更自然。

今天这副能力只存在一半：

- **机器面**已经有了：`fleet-architect` 工具面（`fleet_list` / `fleet_spec_read` / `fleet_draft` / `fleet_apply`）能读完、起草、校验、落地；`/fleets` 的页头也已经有副驾入口（`/api/fleets/copilot` 解析到 `fleet-architect`）。
- **但它与副驾规范冲突且未被承认**：`copilot-workbench` 要求「工具面只含读工具 + propose_action，不得含写工具」，而舰队副驾实际会拿到 `fleet_apply`（写）；`/api/fleets/copilot` 按 agent id 直接解析，绕过了按形状取 pack 的闸。今天没有人检查这条冲突，下一个人会照着自己理解改坏任一面。
- **智语面完全没有**：没有 MCP 工具，没有副驾入口；房间创建/邀请/上限/预算只能手工点表单。
- **发现性差**：两个面的空态只说明「还没有…」，不告诉用户下一步可以是「让 AI 起草」。

本变更把「复杂面的副驾」从半个实现补成一条有明确读/写边界的契约：读得到宿主数据、写只经人的确认、每面一个专属副驾、空态直接给入口。

## What Changes

- **副驾面集合扩展到五个**：`chat` / `dock`（线看板与市场）/ `fleets`（智能体团队）/ `zhiyu`（智语首页）/ `wanxing`（跨线副驾）。每面一张 card，三轴（壳 / 上下文 / 工具）各自解析，沿用 `copilot-workbench` 既有模型。
- **舰队面工具面如实化**：读工具为 `fleet_list` + `fleet_spec_read` + `fleet_turns_read`；直接写只有 `fleet_apply` 一项，且 SHALL 只在该面出现（`guidance_submit` 落 pending patch、须 owner 批准，属提议通道）。批准纪律沿用 `agent-fleet-architect` 的对话级批准（先呈现完整草稿 diff 与成本预估、等用户明确同意后才 apply，apply 前服务端重校验）。把这条窄豁免写进规范，使「读+提议」不作普遍豁免。
- **智语面新增只读 + 提议工具面**：新 MCP `zhiyu-manager`，读：`zhiyu_rooms_read`（房间名册）、`zhiyu_room_read`（单房间：成员、回复上限、预算、状态）、`zhiyu_notices_read`（未读与邀请）。提议：`zhiyu_propose_create_room`、`zhiyu_propose_invite`、`zhiyu_propose_update_room`（改名/上限/预算）、`zhiyu_propose_end_room`。提议工具 SHALL 只产出结构化提案卡，MUST NOT 直接写；用户点确认后由浏览器经既有 REST 执行（与手工表单同一条路径、同一鉴权）。
- **副驾上下文每回合送达**：两面的 card 声明宿主上下文键（`surface` / `page` / `selection` / `roomId` / `fleetId`），并按 `copilot-workbench`「上下文必须送达模型」的既有要求随每回合提交，不只是显示。
- **空态即入口**：两个面的空态主行动 SHALL 是「让 AI 起草一个」，点击打开该面副驾并带上页面上下文；手工创建保留为次行动。
- **入口收敛**：智语首页没有原生对话入口，因此允许挂副驾；智语房间页已有原生对话，MUST NOT 再挂第二个。

**非目标**

- 不在空间（房间）内挂副驾（与 `copilot-workbench`「每面至多一个对话入口」冲突）。
- 不打开「AI 自动执行」：所有写都必须有一次人的确认；智语提议不自动落地，舰队 apply 仍需对话级批准。
- 不改 `agent-fleet-architect` 的结构校验、草稿格式或 apply 语义。
- 不引入新的存储或后台任务；提议卡不落库，确认直接调用既有 REST。
- 不做智语房间的运行时指挥官（那是 `zhiyu-room-commander` 的范围）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `copilot-workbench`: 扩展可挂副驾的面集合（新增 `fleets`、`zhiyu` 两个面及其 card）；为舰队面的写工具增加一条**窄豁免**并写明其批准纪律；新增「复杂面的空态把副驾起草作为主行动」；新增「面专属读工具必须真的读得到宿主数据」与「智语提议只产出提案、确认走既有 REST」两条行为要求。

## Impact

- **代码**：`packages/core/src/lib/copilot-card.ts`（面集合 + 各面内建 card）；`web/src/components/CopilotDock.tsx`（`lineForLocation` 与 context 通道扩展、智语入口）；`web/src/pages/ZhiyuPage.tsx`（空态主行动）；`web/src/components/ActionCard.tsx` 或同级新增提案卡渲染；`server/zhiyu-manager-mcp.js`（新建，只读+提议）；`server/routes/misc.js`（`/api/config` 的卡片枚举）；`mcp.example.json` / `platform.bundle.json`（挂载新 MCP，按既有供给形状）。
- **规格**：`copilot-workbench` 增加 delta（MODIFIED 一条 + ADDED 三条）。**注意**：现有 `copilot-workbench` 的工具面要求与舰队副驾今天的行为冲突，本变更选择「窄豁免」而不是「收回 fleet_apply」；若评审倾向反过来，需同时改 `agent-fleet-architect` 的批准纪律。
- **验收**：舰队长面真跑一次「起草 → diff → 确认 → 落库」；智语面真跑一次「提议建房 → 确认 → 房间出现」。探针须对真实 REST 求值，不以接口 200 代替。
- **风险面**：`zhiyu-manager` 是新 MCP，按既有 graceful degradation 接入（不可用时聊天照常、该面降级为无读工具），不得让启动失败拖垮 cell。
