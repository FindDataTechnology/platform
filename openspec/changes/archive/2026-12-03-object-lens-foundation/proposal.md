# Proposal

## Why

团队看板的「层次和条理」不是配色问题，是**同一批对象在三套互不认识的呈现机制里有三种语法**（团队 hub 手写的 513 行组件、线看板的 catalog×view、pack console 的六块封闭声明），而唯一用户可编排的那套（线看板）被钉死为只服务五条外部产品线。更硬的一刀在「待拍板」：同一条 `decision_items` 行在六个入口以六种字段子集出现，且**根本连不回产生它的那次执行**——`decision_items` 与 `member_reports` 没有 `run_id`/`turn_id`，而 `member_turn_events` 有完整的 `run_id / parent_turn_id / edge_kind / trace_turn_id`。所以点开一条拍板只能看到题面，看不到它前面的报数、同 run 的其它回合、发起它的那个 turn 调了什么工具、批准后要注入的下一次回合。

这是产品面而非壹座内部件：任何人要定义自己的看板与流程，前置条件是**对象先有稳定地址、对象之间先有可走的边**——这一层不存在，用户自定义就只能又一次变成每个团队手画一块组件。

## What Changes

- **对象注册表（单一地址权威）**：为看板/流程会引用的对象建立闭合 `kind` 注册表——`fleet | run | turn | decision | report | input-request | artifact | agent | deployment`——每个 kind 声明其稳定 id 形状、一句摘要投影、允许的动作（动作仍是 **data**，命名该对象所属车道自己的既有端点），以及它在 URL 里的地址形状。注册表是零依赖模块，服务端与前端同读。
- **对象读面（一个对象一个 endpoint）**：`GET /api/objects/:kind/:id` 返回该对象的摘要投影 + **邻接边**（父/子/相关：哪个 run 产生了它、它后面接了什么、它引用了哪些 artifact）。读面只调用既有读路径，MUST NOT 另造状态机、MUST NOT 成为第二份真相。
- **补齐缺失的边（本 change 唯一的数据写入面）**：`decision_items` 与 `member_reports` 新增 `run_id` / `turn_id` 两列（可空，旧行留 NULL），在既有写入缝（escalate / report_status 的归因路径）落值。读面必须把「无 run 关联（旧行或非舰队来源）」与「run 已清理」判成两种可区分的状态。
- **统一深链**：`/fleets/:fleetId?focus=<kind>:<id>` 一类深链让任一入口（hub 卡片、经营坞徽章、待办页 `/inbox`、驾驶舱横幅、检查器）指向同一对象地址；同一对象在六处显示同一摘要投影，不再各挑字段子集。

**非目标（划清本 change 边界）**：View Spec / 块类型（group、stage-column、matrix）/ 用户可编排看板——属下一刀，任务里只留接线点；不改任何既有状态机；不新建取数通道；不让用户写查询或端点。

## Capabilities

### New Capabilities

- `object-addressability`: 可寻址对象注册表 + 对象读面 + 邻接边投影——看板与流程引用的每一个对象都有稳定地址、一句摘要、一份邻接边，任一入口能 deep-link 到同一对象并看到它与上下游的关系。

### Modified Capabilities

- `agent-fleet-decision-lane`: 「成员岗位可提交结构化拍板项」新增一条要求——拍板项 SHALL 记录产生它的 run 与会话回合标识，使其可从拍板项回溯到那次执行；本要求改变的是 spec 级行为（拍板项的字段与可回溯性），不是实现细节。
- `agent-fleet-report-lane`: 报数条目 SHALL 记录产生它的 run 标识，使报数能从 run 反向枚举、从拍板项的前序报数可寻。

## Impact

- **代码/仓**：`paas` — 新增 `lib/object-kinds.js`（零依赖注册表，与 `console-blocks-spec.js` / `board-spec.js` 同姿态，网关可 import）、`server/routes/objects.js`（读面）、`server/routes/fleets-db.js`（两列 ALTER + 写入缝）、`web/src/lib/object-links.ts`（前端从注册表取地址）、`web/src/pages/FleetsPage.tsx` 与 hub/待办页的链接改造；Deep-link 解析器在 web 路由层。
- **数据**：`decision_items`、`member_reports` 各加两列（SQLite `ALTER TABLE ... ADD COLUMN`，可空，回填只对能确定的行做，其余 NULL）。无破坏性迁移，无需 down-migration。
- **安全**：对象读面沿用各对象既有 owner 作用域；注册表里每个 kind 的「允许动作」只是 data（端点名），从不执行、从不携带凭据。
- **用户面**：六个待拍板入口第一次指向同一对象；点开一条拍板能看见它的 run、前后回合与工具调用；团队/其它宿主将来可复用同一地址约定而非再画一套。
- **依赖**：无新增 npm 依赖。
