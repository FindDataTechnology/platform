# Tasks

## 1. 三件内联技能

- [ ] 1.1 写 `tide-recon-web` 正文（≤60 行）：多源交叉纪律、每条外部断言带出处 URL、禁止单一二手源立项、按 harness 的落地方式（claude → WebSearch/WebFetch；doubao → curl 经 proxy / eco-mcp-fetch）、失败降级不阻断立账 — **verify**: 正文入 manifest `skills[].content`，frontmatter 齐（name/description），敏感键扫描零命中
- [ ] 1.2 写 `tide-recon-github` 正文（≤60 行）：`gh api` / `gh search code` / `gh search issues` / `git ls-remote` 选用矩阵与命令模板；「调用方与提供方都在远端 main」核验纪律 — **verify**: 同上；正文内命令可复制执行（至少 ls-remote 一条实跑过）
- [ ] 1.3 写 `tide-blueprint-map` 正文（≤60 行）：`fleet-packs/*/blueprint.json` 与 manifest 的 boundary/scenes/agents/roles/pillars 结构与读法；如何把产品上下文喂给立账判断 — **verify**: 同上；引用真实文件路径（如 blueprints/ontology-builder/blueprint.json）且路径存在

## 2. pack 资源面

- [ ] 2.1 manifest `skills[]` 增三件；`agents[tide-proposer].resources.skills` 增三件引用 — **verify**: pack 校验 `module_bad_skill_ref` 不触发；proposer skills 数组含 4 件（含原 tide-openspec-workflow）
- [ ] 2.2 manifest `mcpServers[]` 增 `{registryName: "eco-mcp-fetch", allowTools: ["fetch"]}`；proposer `mcpTools` 增 `eco-mcp-fetch: ["fetch"]` — **verify**: pack 校验过；其余五岗 mcpTools 与变更前逐字段一致
- [ ] 2.3 实测 eco-mcp-fetch 在目标部署可达性（gateway token 供给） — **verify**: 一次真实 fetch 调用成功（或记录不可达并确认技能降级路线为主，见 design Open Question）

## 3. topology 同步与夹具

- [ ] 3.1 `server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-proposer"]` 增 `fetch` — **verify**: `validateTideTopology` 对真实两 manifest 全绿
- [ ] 3.2 夹具双书：仅改 manifest（topology 未同步）→ validate 报 `TIDE_ROLE_MCP_TOOLS_WIDEN`；仅改 topology（manifest 未声明）→ 不误报；两处齐 → 绿 — **verify**: 三条测试各一，进 `node --test`

## 4. cadence 与 KPI

- [ ] 4.1 `tide-coding-fleet/template.json` 的 proposer 成员：`cadence.promptTemplate` 的「读蓝图」指向 `tide-blueprint-map`，新增外部证据出处纪律一句 — **verify**: prompt 文本含 `tide-blueprint-map` 与「出处」
- [ ] 4.2 proposer 成员 `kpiSlots[]` 增 `{key: "external_evidence_cited", label: "外部证据引用", unit: "条"}` — **verify**: template 校验过（fleet 装配不报错）

## 5. 真机验收与收口

- [ ] 5.1 真跑一轮 proposer（绑定新 pack）：产出中至少一条 proposal 引用外部证据（URL / gh 输出 / blueprint 路径），命令与输出摘录落 `notes/` — **verify**: 产出可直接 grep 到出处；零引用则判红（不得以「技能已声明」代替）
- [ ] 5.2 边界负例：检查变更后 proposer 工具面无浏览器类、无 blueprint-author 写工具；MCP 新增仅 fetch — **verify**: 断言清单逐项为零/仅一项
- [ ] 5.3 pack 版本 bump（tide-coding-roles 与 tide-coding-fleet），跑 pack 校验与 check-locales — **verify**: 校验全绿；install 面正常
- [ ] 5.4 `openspec validate equip-tide-proposer-recon --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 tide-proposer-recon

## Workflow follow-up

- 浏览器 / 真搜索 API / GitHub MCP 注册 明确不在本变更（proposal Non-goals）；需要时另立。
- 5.1 真跑若发现 doubao harness 对 fetch/curl 行为异常，记录并调整技能落地矩阵（技能是活文档，允许跟跑修正）。
