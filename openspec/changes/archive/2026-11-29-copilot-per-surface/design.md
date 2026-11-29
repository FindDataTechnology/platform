# Design

## Context

- 副驾是一个单例 dock（`web/src/components/CopilotDock.tsx`），内容是 `/chat?embed=copilot&board=<line>` 的同源 iframe；`lineForLocation()` 把 `/boards/*`、市场、`/fleets*` 映射成线，其余为 null。页头触发器只派发一个 `copilot-dock:open` 窗口事件，dock 自己按路由取上下文。
- `packages/core/src/lib/copilot-card.ts` 的面枚举是 `chat | dock | zhiyu | wanxing`；`surfaceMountsDock()` 目前只允许 `dock`。`zhiyu` 在类型里存在但没有任何调用点。
- `server/routes/fleets.js` 的 `/copilot` 按 agent id `fleet-architect` 解析已安装包；`server/fleet-architect-mcp.js` 是一个 loopback 客户端，五个工具与 `agent-fleet-architect` 规范逐字对应。
- 智语的写路径只有 REST（`/api/zhiyu/rooms`、`/invites` 等），没有 MCP；页面自己用 `jcall` 调它们。
- 跨线副驾 `shouldMountWanxingCopilot()` 已经在 `/zhiyu*` 与 `/fleets*` 上退场，两个面不存在第二个对话入口。
- 工具是按 **cell** 组合的（dsh profile + pack 的 `allowTools`），不是按 card 过滤；card 的 `readTools` 目前是声明与 UI 依据，不是运行时闸。

## Goals / Non-Goals

**Goals:**

- 两个复杂面有副驾，且工具边界与规范一致（读得到、写需确认）。
- 不引入第二套对话/审批 UI（尽量复用手势与组件）。
- 空态直接把人带到副驾。

**Non-Goals:**

- 不做 per-surface 工具隔离（那需要改 dsh 组合模型，超出本变更）。
- 不做提案持久化（提案是消息的一部分，不落库）。
- 不在房间内挂副驾。

## Decisions

### D1：面枚举加 `fleets`，把闲置的 `zhiyu` 定义为智语首页

`COPILOT_SURFACES` 改为 `chat | dock | fleets | zhiyu | wanxing`；`surfaceMountsDock()` 返回真于 `dock | fleets | zhiyu`。`lineForLocation()` 已返回 `"fleets"`，新增 `/zhiyu`（仅首页，不含 `/zhiyu/:roomId`）→ `"zhiyu"`。`/zhiyu/:roomId` 不匹配，因此房间页不会出入口。

替代方案「新开一个 `surface` 查询参数」：dock 的 URL 与历史 e2e 都锚在 `board=`，加参数要么双写要么迁移；把 `board` 当作「宿主面 id」使用是零成本且向后兼容的。

### D2：智语面用内置 `zhiyu-manager` MCP，按「提议即工具结果」设计

新建 `server/zhiyu-manager-mcp.js`（stdio，照 `board-mcp.js` 的形状）：

- 读：`zhiyu_rooms_read`、`zhiyu_room_read`、`zhiyu_notices_read`，直接走既有 REST 处理函数（loopback）。
- 提议：`zhiyu_propose_create_room`、`zhiyu_propose_invite`、`zhiyu_propose_update_room`、`zhiyu_propose_end_room`，返回
  ```json
  { "proposal": { "kind": "zhiyu.room.create", "title": "...", "fields": [...], "confirm": { "method": "POST", "path": "/api/zhiyu/rooms", "body": {...} } } }
  ```
  不含任何写副作用。

前端在 `ToolBlock` 里按工具名后缀 `__zhiyu_propose_` 命中，渲染 `ZhiyuProposalCard`：逐字段列出、确认/取消；确认时用页面同一个 `jcall` 打 `confirm` 里的 method/path/body。服务端不需要新的审批表——写仍然由带用户身份的 REST 校验，提案只是「预填好的表单」。

替代方案「进 action gate（propose_action）」：gate 的执行器按注册表路由到 MCP server/tool，而智语的写是进程内 REST，不是 MCP 工具；硬塞需要给 gate 加第三种执行器，收益只是复用一张卡的外观。用同一个卡片组件复用外观即可。

替代方案「提案落库、后台执行」：一旦落库就要状态机、过期、幂等；而用户就在页面上，同步确认更简单。

### D3：舰队面保留 `fleet_apply`，以窄豁免换能力完整

舰队面不重写。`/api/fleets/copilot` 继续按 agent id 解析；`fleets` card 声明读工具三件与唯一写工具 `fleet_apply`；规范里把这条写成显式例外，并要求批准纪律由 `agent-fleet-architect` 承担（草稿 diff + 成本预估 → 用户同意 → apply → 服务端重校验）。

为什么不收回 `fleet_apply` 改成提案：那会与 `agent-fleet-architect`「批准是对话级、不引入独立结构化批准工具」直接冲突，等于推翻一个已上线并有 e2e 的设计。窄豁免把冲突显式化，成本最低。

### D4：`zhiyu-manager` 全局挂载，靠「提议无副作用」而非工具隔离守安全

MCP 挂进 `platform.bundle.json` / `mcp.example.json` 的全局列表（与 `board`、`actions` 同形）。这样主对话也能管理房间——这是能力而不是漏洞：读工具只读，提议工具不写，确认永远在浏览器。card 的 `readTools` 继续作为该面「声明它依赖什么」的文档与 UI 依据；运行时隔离不在本变更内（见 Non-Goals）。

启动失败按 graceful degradation 处理：MCP 子进程起不来只记一条警告，聊天与页面照常。`requiresEnv` 让它在**没有 gateway 的部署**（单进程 / 桌面）里直接不装配——那里 `/api/zhiyu/*` 本来就不存在，装了也只会诚实报错，不如不出现。

### D5：空态按钮复用既有 `copilot-dock:open` 事件

`/fleets` 与 `/zhiyu` 空态的主按钮派发 `window.dispatchEvent(new CustomEvent("copilot-dock:open"))`；dock 的 `lineForLocation` 会按当前路由得出 `fleets`/`zhiyu`，无需传参。次按钮保留现有的手工创建对话框/入口。

替代方案「空态直连新建表单」：那只是把旧入口换个位置，没有回答「AI 能帮我建」这个产品诉求。

### D6：上下文通道加两个通用键

dock 的 postMessage / URL 上下文已有 `board` 与 `fleetId`。新增 `surface`（固定为面 id）与 `selection`（当前选中的 fleetId/roomId）。`/chat` 嵌入侧把 `surface` 放进上下文条并随每回合提交（既有 `withCopilotContext` 路径），不新增协议。

## Risks / Trade-offs

- **提案卡的确认是一次新的 REST 调用点，可能与页面状态不同步** → 确认成功后派发既有的刷新事件（`refresh()` / `sessions:refresh` 同族），并复用页面的错误提示。
- **`board=zhiyu` 会被线看板的适配器误当成一条线** → `zhiyu` 不在 `BOARD_LINES`，适配器不会命中；dock 的 preset 解析在 `fleets` 之外仍走线看板开关，需在 `lineForLocation` 分支里对 `zhiyu` 直接返回（跳过 boards 逻辑）。
- **全局挂载让主对话也有舰队/房间工具** → 可接受；若后续要求隔离，需要按面组合 dsh 工具，属独立变更。
- **`fleet_apply` 被模型误用** → 由 `agent-fleet-architect` 的提示词纪律 + apply 重校验兜底；副驾不新增自动触发路径。
- **两个空态按钮的 e2e 可能依赖旧文案** → 验收里先改断言再改实现，避免「测试没跟上产品改动」的那类红。

## Migration Plan

1. 面枚举与 `lineForLocation` 扩展（纯前端，先让 `/fleets` 走 `fleets` card）。
2. `zhiyu-manager` MCP + 提案卡（可先只读，再加提议）。
3. 空态主行动。
4. 真跑两条完整链路（舰队起草→确认→落库；智语提议→确认→房间出现），附读数。
5. 回滚：MCP 未挂载即退化为主对话无工具、副驾可对话不可读；前端可整体 revert。

## Open Questions

无。
