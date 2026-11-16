## Why

团队创作的**构造面与编辑面能力集几乎不相交**，导致「在 GUI 里从零造出一支团队」不可达，而「造出来的团队真能装上」这件事直到铸造之后才被检验。

三处实测断点（全部带位置）：

1. **空白团队文档是死路。** `fleet.members` 非空是硬校验（`server/fleet-template.js:212` → `fleet_members_empty`），但三桶卡的 onChange 只回写 `{agents, skills, mcpServers}`（`AgentStudioPage.tsx:901`），没有任何路径把 agents 投射成 members。新建空白团队 → 校验永远红 → 唯一出口是 JSON 轨粘或 starter 种子。文档态画布的节点也恒为 `slots:[] cadenceEnabled:false`（`web/src/lib/workspace-canvas.ts`），点节点无抽屉——岗位的 cron / promptTemplate / KPI 槽位 / parentRef 在文档里等于隐形。

2. **闭包不校验，缺岗静默化。** `pack-preset` 成员的 `presetId` 必须命中同一包 `agents[].id`，但校验链只查形状（`parseFleetTemplate`），不查这条指向。装上之后 `fleet-provisioner.js:83-86` 用 `catalogAgentIds()` 查不到就把岗位标 degraded——**岗位照建、名字照在、能力没了，且无报错**。今天唯一的兜底是 trial 的 `post-materialized` 断言，已经铸完装完烧完钱。同类的依赖闭包闸（`toolClosureErrors`）已经存在（`server/blueprint-validate.js:332`），唯独成员→本包 agent 这条没有。

3. **面在撒谎，且生态闭环断在最后一跳。** Studio 检查器给共享规格书传 `skills={null}`（`AgentStudioPage.tsx:1123`），而技能桶明明可编辑；AI 起草浮层仍把技能行标成 inert（`AiDraftOverlay.tsx:84`）。同一个 agent 在市场详情是三桶、在创作面是两桶。另：`GET /:id/export`（`fleets.js:2112`）与 `POST /:id/promote`（`fleets.js:3529`）在 `web/src` 全仓零调用方——「用—养—传」只剩「用」，「养」（改完回到文档）与「传」（导出成模板）没有入口。

现在做的理由：批 1 是**纯服务端、零 UI 风险**的闸，且我们已经用存量资产核对过它不会误伤（8 支官方种子的自引用全部命中 `agents[]`；两个 `agents: []` 的蓝图用跨包真 id，落在豁免侧）。先把闸立起来，后面批 2 的图形编辑才有可判红的靶子。

## What Changes

- **成员闭包闸**：校验链新增一段——`pack-preset` 成员的 `packId` 为自引用（`{{PACK_ID}}` / `{{PACK_ID:self}}`）时，`presetId` SHALL 命中文档自己的 `content.agents[].id`；未命中逐字段指名拒绝，稳定 code `fleet_preset_unresolved`。`${param}` 参数占位与 `{{PACK_ID:<other>}}` 跨包引用静态不判（如实留空，交给实化期的既有降级路径）。
- **空白团队不再死路**：三桶卡旁的 agents 增删同步进 `fleet.members`（成员 ref/title/target 的可逆投射），并新增**岗位抽屉**——title / target / parentRef / 节奏（被动·每小时·每天·自定义）/ promptTemplate / KPI 槽位。字段集逐字复用活舰队 `InspectorDrawer` 与 `MemberComposerDialog` 的形状，节奏语法糖抽成共享 lib 两边同源；画布设计模式增「加岗」动作。
- **验收断言表单化**：`acceptance` 从只能 JSON 粘改为可增删的表单行（kind 下拉 + target + expect/rubric），校验语义不变。
- **规格书不撒谎**：Studio 检查器传真实 `skills`；AI 起草的技能行可被采用（与其它字段同一道「采用」闸）。
- **词表落地**：sidebar `nav.agents` 五语言由「素材市场 / Materials / マテリアル…」改为「智能体市场 / Agent Market…」（spec `agent-builder-hub` 已钉该定名，live 未落地）。「新建」入口的 kind 跟随当前文档，不再在团队文档里掉去建 agent。
- **用—养—传接线**：活舰队页接上既有的导出（下载模板 JSON）与晋升（fork 成 Studio 文档）两条端点。晋升通道未配置时如实呈现 503，不伪造成功。

## Capabilities

### New Capabilities

无——本变更全部落在既有能力的需求细化上，不引入新的能力域。

### Modified Capabilities

- `fleet-blueprint-studio`: 新增「成员闭包在校验期判定」要求（self-ref presetId 必须命中本包 agents；跨包与参数占位如实豁免），并把归属说明钉进既有「校验链复用，禁新立第二套」的边界。
- `agent-builder-workspace`: 新增「岗位编制在画布内可编辑」与「验收断言表单化」两项要求；并把「空白团队文档可达批准」写成显式场景（今天结构不可达）。
- `agent-spec-sheet`: 新增「消费面 SHALL 传真实桶数据」要求——空桶由数据为空导致的显式空态承载，SHALL NOT 由消费面传 `null` 伪造。
- `agent-builder-hub`: 修正一级入口定名的落地要求（五语言词条的实际值），并把「新建入口 kind 跟随当前文档」写入门面承接契约。

## Impact

**服务端**：`server/blueprint-validate.js`（新增闭包段并合入 finding 汇总与 `findings` 分桶）；无新端点、无路由改动。

**前端（壹座 + 谦面同源，`facet/web/src/StudioView.tsx` import 同一个页面，自动同时落地）**：
`web/src/pages/AgentStudioPage.tsx`（成员/验收编辑、规格书 skills 传参、新建入口 kind）、
`web/src/components/studio/`（新增岗位抽屉与验收编辑器；`AgentBucketsEditor` 增 members 同步出口）、
`web/src/components/studio/AiDraftOverlay.tsx`（技能行解禁）、
`web/src/components/fleet/FleetCanvas.tsx`（设计模式加岗动作）、
`web/src/lib/workspace-canvas.ts`（可逆投射：agents ⇄ members）、
`web/src/lib/`（节奏语法糖共享 lib）、
`web/src/components/fleet/`（导出/晋升动作）、
`web/src/locales/{zh-CN,en,es,fr,ja}/common.json`（五语词条 + 新增键）。

**数据**：无 schema 变更。存量文档在闭包闸下零行为变化（已核对 8 支官方种子 + 存量蓝图）。

**不做**：不引 `fd-agent-graph`（typed-port / `may-dispatch` 在 3–20 岗规模上不构成痛点，跨仓无验收对象）；不新建端点；不改 pack 发布链、团队目录卡与驾驶舱。
