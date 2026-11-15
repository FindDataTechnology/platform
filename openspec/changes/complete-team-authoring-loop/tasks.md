## 1. 批 1 · 成员闭包闸（服务端，先行出片）

- [x] 1.1 在 `server/blueprint-validate.js` 新增闭包段导出的纯函数 `memberClosureFindings(content)`：仅对 `target.kind === "pack-preset"` 且 `packId` 字面量为 `{{PACK_ID}}` / `{{PACK_ID:self}}` 的成员，检查 `presetId` 命中 `content.agents[].id`；跨包 `{{PACK_ID:<name>}}`、含 `${param}` 的字段、非 pack-preset 成员一律跳过。验证：新增 `scripts/test-blueprint-member-closure.mjs`（`node --test`），覆盖 4 条豁免 + 1 条命中 + 1 条未命中。
- [x] 1.2 未命中 finding 的原文点名成员 `ref` 与未解析的 `presetId`，`entry` 指向 `fleet.members[i].target.presetId`，`code` 固定为 `fleet_preset_unresolved`。验证：单测断言 finding 三字段（error 文本含 ref 与 presetId、entry 精确路径、code 值）。
- [x] 1.3 把该段合入 `validateBlueprint` 的同一条链与 `findings` 分桶（新增 `memberClosure` 桶），保持 `withCode()` 兜底与既有各段顺序不变。验证：单测断言 `findings.memberClosure` 存在且其它桶内容与改动前逐字节一致（对同一份合格文档跑前后比对）。
- [x] 1.4 前端错误码映射：`web/src/lib/error-codes.ts` 加 `fleet_preset_unresolved` → `studio.errors.fleet_preset_unresolved`；五语 locale 补齐该键。验证：`node scripts/check-locales.js` 绿；单测断言每条 code 恰一个键。
- [x] 1.5 存量资产零回归：对 `docs/fleet-templates/*.seed.json`（8 支）与 `fleet-packs/blueprints/*/blueprint.json`（7 份）逐一跑闭包段，断言零新增 finding。验证：`scripts/test-fleet-templates.mjs` 与新增单测同时绿；报告打印每份资产的成员数与命中数。
- [ ] 1.6 批 1 出片：走 `fd-build-channel` 判路 → 快照 → bump → ArgoCD 滚版 → pod 内实证（对同一份错 presetId 草稿调 `POST /api/blueprints/:id/validate` 应返回该 code）。验证：pod 内实测响应记录在案；旧 UI 打开/保存存量草稿零异常。

## 2. 批 2 · 岗位编制与验收表（画布内可编辑）

- [x] 2.1 抽共享节奏 lib：把活舰队 `MemberComposerDialog` 的节奏语法糖换算（被动/每小时/每天/自定义 → cron）提为 `web/src/lib/cadence-draft.ts`，两侧引用同一实现。验证：单测覆盖四种模式与非法 cron；`FleetsPage` 建岗行为逐字节不变（对表单输入跑前后快照比对）。
- [x] 2.2 抽成员⇄智能体可逆投射：`web/src/lib/member-agents-projection.ts` 提供 `addMemberWithAgent` / `removeMemberWithAgent` / `checkPairing`（后者即闭包段的前端预演）。验证：单测覆盖加岗生成配对、删岗清理配对、改 agent id 后 `checkPairing` 报断裂。
- [x] 2.3 画布设计模式增「加岗」动作：点画布空白处或工具栏新增岗位 → 同时写 `content.fleet.members` 与 `content.agents`，标题默认聚焦。验证：e2e 新建空白团队 → 加一岗 → `ws-canvas` 出现该节点且校验不再报 `fleet_members_empty`。
- [x] 2.4 岗位抽屉：复用 `InspectorDrawer` 配置页的字段集（标题 / target / parentRef / 节奏模式与参数 / promptTemplate / KPI 槽位四项）与 `MemberComposerDialog` 的建岗表单形状，落在 Studio 侧新组件。走 `patchContent({fleet})` + 既有自动保存。验证：e2e 改节奏为自定义 cron → 刷新页面后值不变；单测断言抽屉产出与 `parseFleetTemplate` 白名单位置一一对应。
- [x] 2.5 画布节点呈现已声明字段：`workspace-canvas.ts` 的投射把 `cadence` 与 `kpiSlots` 带到节点上（今天恒为空）。验证：e2e 断言声明了节奏的节点渲染出节奏标记，未声明的仍读「被动」。
- [x] 2.6 验收断言表单：新增 `web/src/components/studio/AcceptanceEditor.tsx`，`kind` 下拉取自既有 `TRIAL_ASSERTION_KINDS`，`target` 下拉取自当前成员标题，`rubric`/`expect` 按 kind 条件显示。验证：e2e 加一条 `report-landed` + 一条缺 rubric 的 `llm-judged` → 前者通过、后者行内报 `acceptance_rubric_required` 且定位到该行。
- [x] 2.7 双轨同源：表单写入后切 JSON 轨呈现同形条目，反向亦然；两轨都不得绕过 `normalizeAcceptance`。验证：e2e 表单加断言 → 切 JSON 轨 → 字段逐项相等 → 切回不变。
- [ ] 2.8 批 2 全链真机腿（本变更的核心验收）：新建空白团队 → GUI 加两岗并各填节奏 → 校验全绿 → 批准 → 铸造（限流窗口内单次）→ `from-template` 实化 → 驾驶舱两岗在岗且**无 degraded**。验证：真机走查记录 + 截图；若把某岗 `presetId` 改错，同一腿必须在校验面先红（这条同时证明批 1 在位）。

## 3. 批 3 · 规格书与门面诚实性

- [x] 3.1 Studio 检查器传真实技能桶：`AgentStudioPage.tsx:1123` 的 `skills={null}` 改为当前文档的 `content.skills`。验证：e2e 同一文档在检查器与市场中技能条数一致。
- [x] 3.2 AI 起草技能行解禁：`AiDraftOverlay.tsx` 的 skills 行 `enabled: false` → `true`，删掉过期的 `skillsNote` 文案与其注释（批 2 起技能桶已可写）。验证：e2e 起草返回技能 → 勾选采用 → 技能桶落库；五语删键后 `check-locales` 绿。
- [x] 3.3 一级入口定名落地：五语 `nav.agents` 改为「智能体市场 / Agent Market / エージェントマーケット / Mercado de Agentes / Marché d'Agents」。验证：`check-locales` 绿；e2e 切五种语言断言标签文案而 slug/testid 不变。
- [x] 3.4 新建入口 kind 跟随：头部 `ws-new-agent-entry` 与画布空态 `ws-canvas-new` 按当前 `docKind` 决定新建类型（无文档时默认 agent）。验证：e2e 在 team 文档点新建 → 新文档 kind=team 且呈团队专属段；在 agent 文档点新建 → kind=agent 且无 ribbon。
- [ ] 3.5 批 3 走查与出片（前端随班）：五语真机腿 + 上述 e2e 全绿 + 生产走查。验证：记录在案。

## 4. 批 4 · 用—养—传接线

- [x] 4.1 导出入口：团队详情面加导出动作，调用既有 `GET /api/fleets/:id/export`，以文件下载交付。验证：e2e 触发下载并断言 JSON 含全部成员与编导边、不含报数/会话字段。
- [x] 4.2 晋升入口：团队详情面加晋升动作 + 确认界面，调用既有 `POST /api/fleets/:id/promote`；确认界面按既有 v1 契约列出 fork 范围与「未包含：记忆/会话历史」。验证：e2e 断言确认界面文案；通道未配置时断言呈现 `promote_channel_unconfigured` 语义原因且不呈现成功。
- [x] 4.3 回路验证：导出的模板清单喂回 `POST /api/fleets/from-template` 实例化为一支新团队，节奏/槽位/编导边与导出时一致。验证：单测或真机腿覆盖一次回装。
- [ ] 4.4 全变更收口：`openspec validate --change complete-team-authoring-loop --strict` 绿；`check-locales` 五语绿；既有 `test-blueprints.mjs` / `test-fleet-templates.mjs` / `test-fleet-owner-surface.mjs` 全绿。验证：命令输出记录在案。
