## Context

三处结构性事实约束了实现路径（动机见 `proposal.md`）：

1. **校验链是单条链、单份 findings 分桶。** `server/blueprint-validate.js::validateBlueprint` 把 shape / knowledge / judgeModel / acceptance / fleet / manifest / toolFace / toolClosure 八段摊平成一个 `errors` 数组，同时按段给出 `findings` 分桶，任何无 `code` 的 finding 由 `withCode()` 兜底派生稳定码（`blueprint-validate.js:335`）。新加的闭包段必须落进这条链，不另起一路。

2. **同一种指向上有两种 ID 语义。** `members[].target.presetId` 对自引用成员由 install 链物化成**包的 agent id**（`catalog.js::packAgentDoc` 直接沿用 `a.id`），实化期 `fleet-provisioner.js:83` 用同一 ID 查 catalog。因此「本包自引用时的 presetId」与「content.agents[].id」是同一个命名空间——静态可判。

3. **`facet/web/src/StudioView.tsx` import 的就是同一个 `AgentStudioPage`**（走 `@` 别名进 `web/src`，零拷贝）。工作区的一切前端改动在谦面侧自动同源生效，无需第二份实现；但同理，任何在页面里硬编码「壹座会话才有的能力」都必须继续走既有的诚实边界（该宿主对运行域端点回 501/引导）。

存量资产已核对：8 支官方 starter 种子的 34 个成员自引用全部命中各自 `agents[]`；`fleet-packs/blueprints/` 下两个 `agents: []` 的蓝图用跨包真 packId（`4z4dMrt…` / `YT87-2Ax…`），落在豁免侧。闭包闸对存量零行为变化。

## Goals / Non-Goals

**Goals:**
- 一份**空白团队文档**能只经 GUI 走到校验全绿、批准、铸造、实化，且实化后无 degraded 岗位。
- 成员→本包 agent 的依赖闭包在**校验期**判红，与既有 `toolClosure` 同级同形态。
- 规格书在所有消费面呈现同一份桶数据，不再有「一侧有、一侧空」。
- 既有端点（导出/晋升）从「服务端有能力」变成「用户可达」。

**Non-Goals:**
- 不做法表驱动的通用表单引擎；岗位抽屉与验收表单都是手写的、字段封闭的显式控件。
- 不改 `parseFleetTemplate` 的形状规则（闭包是新的一段，不是对既有段的修改）。
- 不为跨包 `{{PACK_ID:<name>}}` 做铸造前预解析（那会把市场可达性变成校验期依赖，见 D1）。
- 不动驾驶舱的查询/渲染契约（只是接线点）。
- 不做 AI 起草的技能**生成质量**改进（只解禁「采用」通道）。

## Decisions

### D1 闭包闸只判自引用；跨包与参数占位如实豁免

**决定**：仅当 `target.kind === "pack-preset"` **且** `packId` 字面量为 `{{PACK_ID}}` / `{{PACK_ID:self}}` 时，检查 `presetId ∈ content.agents[].id`。`{{PACK_ID:<name>}}`（跨包）与含 `${param}` 的字段一律跳过。

**理由**：自引用的语义是「本包自己的 agent」，其 ID 空间在文档内闭合，静态可判且判错就是真错。跨包的 ID 空间在**市场**里，铸造期 `buildCastManifest()` 才把它解析成真 packId —— 若在校验期就要求命中，等于让「市场此刻可达」成为草稿能不能保存的前提，会把一次网络抖动变成一条校验红，且 `facet` 宿主的 Studio 根本没有那份市场快照。参数占位同理：`${chiefAgent}` 的取值在实化期才定。

**Alternatives considered**：
- *全部静态判*：误伤面太大，且把校验变成联网操作。否决。
- *全部不判（现状）*：缺陷只能在 trial 期暴露，已铸已装。否决。
- *在 `buildCastManifest` 判*：那时 `resolved` 已就位，能判跨包；但铸造是**不可逆**动作（发版 + 限速 10/h），在不可逆动作的最后一跳才拒，用户已经付了批准与铸造的心理成本。校验期能判的那部分必须在校验期判。**两者都做**才是完整答案，但本版只做校验期能判的一半，并把另一半写明为已知缺口（见 Risks）。

### D2 岗位编辑面：抽屉在手，成员是真源

**决定**：`content.fleet.members` 保持唯一真源；三桶段的 `agents[]` 是它的**对偶**。新增「加岗」时同时写两侧（member + agent 条目），并在工作区维护一条纯函数投射（`web/src/lib/`，与 `workspace-canvas.ts` 同层）做双向核对；删除岗位时同源清理。编辑走岗位抽屉，字段集照抄 `InspectorDrawer` 的配置页与 `MemberComposerDialog` 的建岗表单，节奏语法糖（被动/每小时/每天/自定义）抽成共享 lib 两侧共用。

**理由**：`InspectorDrawer` 已经在活舰队上被真机验证过一轮（含 dense-cadence 确认），它的字段集就是「一个岗位有哪些可写字段」的既成答案；再设计一套只会让同名字段在两处漂移。做成「抽屉」而非「表格式批量编辑器」则是因为画布已经是节点的视觉真源，点节点开抽屉是 FleetCanvas 既有的 `onNodeSelect` 交互，零新交互范式。

**Alternatives considered**：
- *在画布上直接内联编辑节点*：@xyflow 节点上的输入控件在缩放/拖动下焦点与命中都不可靠，且会把 26KB 的 FleetCanvas 变成表单宿主。否决。
- *只做批量表格*：与画布的真源关系割裂，用户要维护两个心像。否决。
- *让 agents[] 成为真源、members 派生*：反了——`fleet.members` 是铸造产物与 provisioner 的输入契约，反向派生会让 `packId`/`parentRef`/`cadence` 无处安放。否决。

### D3 验收断言：手写表单，闭集下拉

**决定**：`acceptance` 出表单行，`kind` 用既有 `TRIAL_ASSERTION_KINDS` 闭集做下拉，`target` 从当前文档的成员标题出下拉（可空），`rubric` / `expect` 按 kind 条件显示。表单产出直接改写 `content.acceptance`，由既有 `normalizeAcceptance` 判定。

**理由**：断言是 team 文档**唯一能在试跑期判绿的东西**（`blueprint-trial.js:192` 无断言直接拒跑）。它今天只能靠 JSON 粘，等于把「可售态的入场券」藏在一个开发者轨道里。下拉而非自由文本是因为 kind 是闭集，自由输入只会制造 `acceptance_kind_unsupported`。

### D4 「一个智能体一个规格书」写成不变量，而不是靠调用方自觉

**决定**：把「消费面传真实桶数据」写成 spec 要求（`agent-spec-sheet`），并在 `AgentStudioPage` 传真实 `skills`。同时解禁 AI 起草的技能行采用——它之前 inert 的理由（批 1 时技能桶确实不可写）已在批 2 失效，注释里的 `batch 2 opens the skills bucket` 现在是一句过期谎言。

**理由**：规格书是**唯一**跨面渲染契约，它的正确性靠「所有消费面传真数据」这条不变量，不靠每个消费面各自记得。把不变量写进 spec 才能让下一个人改别的面时守住它。

### D5 导出/晋升：接线，不造第二套

**决定**：只加 UI 入口调用既有 `GET /api/fleets/:id/export` 与 `POST /api/fleets/:id/promote`，零服务端改动。晋升的诚实边界（`promote_channel_unconfigured` 503 / `promote_no_origin` 409）原样上呈。

**理由**：端点已存在且已有测试覆盖（`scripts/test-fleet-templates.mjs`、`test-team-directory-publish.mjs`），缺的只是可达性。任何「顺便重构一下导出逻辑」的想法都会把一次接线变成一次回归风险。

### D6 批序：服务端先出片，前端随班

**决定**：批 1（闭包闸）独立可出片，且必须**先**出——它对旧 UI 零感知，但它是批 2 的靶子：批 2 做完 GUI 加岗后，e2e 腿里「铸→装→驾驶舱两岗在岗」的断言只有闭包闸在位才有意义（否则 presetId 写错也能绿）。批 3/4 是纯前端，可同批。

**理由**：平台既有老律（服务端先行，附加式字段旧 UI 零感知），且这条批序让每一批都有独立的可回滚点。

## Risks / Trade-offs

- **[跨包闭包仍是校验期盲区]** 跨包 `{{PACK_ID:<name>}}` 的 presetId 写错，仍要到铸造期才由 `buildCastManifest` 的依赖解析拒掉（那一步会拒——`missing` 非空即拒），或到实化期降级。→ **缓解**：本版把这条写进 proposal 的边界与本文档，并把「铸造期拒跨包未命中」列为下一版的候选；不在本版扩围，因为它会把市场快照引入校验链。
- **[members 与 agents 双写可能不一致]** 抽屉与三桶卡都能改 agents，若只在加/删岗时同步，改 id 会断开指向。→ **缓解**：闭包闸（批 1）正是这条不一致的**检测器**——任何断裂立刻在校验面判红并点名；批 2 的投射函数做**可逆**双写，且 e2e 腿覆盖「改 id 后校验红」。这是「先立闸再动面」的直接收益。
- **[岗位抽屉与活舰队 InspectorDrawer 漂移]** 两处字段集独立演进。→ **缓解**：字段集与节奏语法糖抽共享 lib；spec 写明「复用建岗面同一套换算」。不做组件级共用，因为活舰队的抽屉绑着写路径回调与回合时间线，强行共用会把文档态拖进运行时依赖。
- **[e2e 腿要真铸造]** 「铸→装→实化」是真动作，会撞发布限流（10/h）。→ **缓解**：腿走 `from-template` 的 dry 边界可分段：铸造段只跑一次并在任务里标注「限流窗口内单次」，其余断言在 `from-template` 与 cockpit 读面完成。
- **[五语词条改动会动 check-locales 基线]** → **缓解**：只改既有键的值（`nav.agents`），不增删键；新增键随各批补齐后跑 `node scripts/check-locales.js`。

## Migration Plan

1. 批 1 出片（服务端）。回滚 = 回退该段。存量草图零感知，无需数据迁移（无 schema 变更）。
2. 批 2/3/4 前端随班（壹座与谦面同镜像双角色，一次出片两侧同时生效）。
3. 无 schema 迁移；无存量文档改写。

## Open Questions

- 岗位抽屉是否需要暴露 `model` / `fallbackModel` / `effort` / `contextBudget`（活舰队抽屉的 persona 段有）？本版**先不做**：这些字段在模板层没有对应的 `parseFleetTemplate` 白名单位置，加进去等于同时改模板契约。留给下一版决定是否扩模板。
