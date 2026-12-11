# Proposal

## Why

提案岗（tide-proposer）的职责被 cadence prompt 写死为三件事：「读蓝图与产品上下文 → 对目标仓远端 main 代码扫描 → 每条立 proposal+spec delta+tasks」。但它的工具面只支撑其中半件：

**现状（fleet-packs/tide/tide-coding-roles/manifest.json 实测）**：
- skills：**1 件**，`tide-openspec-workflow`（OpenSpec 操作手册）
- MCP：**1 个**，`fd-memory` 窄化到 3 个记忆工具
- toolFace：`docs`

**职责与工具面的四道缺口**：
1. **蓝图读不到**——prompt 说「读蓝图」，工具面零蓝图能力；`fleet-packs/*/blueprint.json` 躺在仓库里但没有读它的说明书；
2. **外部事实源缺失**——「立真实缺口」需要看外部世界（上游仓库、issue、网页），今天只能靠 harness 自带工具且行为不确定（claude-code-acp 有 WebSearch/WebFetch、doubao 不确定），无统一纪律；
3. **GitHub 面未显式化**——提案岗既有纪律本就要求「对远端 main 验证」，`gh` CLI 已在机器上，但没有技能把它写成可复用口径（`gh api` / `gh search code` / `git ls-remote` 各自何时用）；
4. **无「用上了」的判据**——即使配了工具，也没有可观测信号证明提案真引用了外部证据。

三条机制约束（查证过代码）决定了修法必须收窄：
- **pack 的 skills 必须内联**（manifest `skills[].content`），宿主技能（web-access/ego-browser/graphify）不可引用 → 只能写精简版；
- **pack 的 mcpServers 只能写 registryName**（禁 url/command/args/headers），市场 30 个 server 里无 playwright、无 GitHub、无通用搜索——仅 `eco-mcp-fetch`（URL 抓取）可用；
- **`tide-topology.js` 的 `TIDE_ROLE_TOOLS` 钉死每岗 MCP 工具叶**——proposer 加任何 MCP 工具必须 topology 白名单与 pack manifest 两处同改，缺一处 `validateTideTopology` 即红。

## What Changes

- **内联三件新技能到 tide-coding-roles pack**（manifest `skills[]`）：
  1. `tide-recon-web` —— 外部事实侦察纪律：多源交叉、必须引用出处 URL、禁止拿单一二手源立项；落地方式分 harness（claude → 原生 WebSearch/WebFetch；doubao → curl 经 proxy 或 eco-mcp-fetch）。
  2. `tide-recon-github` —— GitHub 侦察口径：`gh api` / `gh search code` / `gh search issues` / `git ls-remote` 的选用矩阵；「验证调用方与提供方都在远端 main」的既有纪律写成命令模板。
  3. `tide-blueprint-map` —— 蓝图读法：`file-packs/*/blueprint.json` 与 `packs/*/manifest.json` 的结构（boundary/scenes/agents/roles/pillars）、怎么把「产品上下文」从蓝图抽出来喂给立账判断。
- **pack 增引 `eco-mcp-fetch` MCP 引用**（URL 抓取），proposer 的 `mcpTools` 增 `eco-mcp-fetch: [fetch]`。
- **topology 白名单同步**：`TIDE_ROLE_TOOLS["tide-proposer"]` 增 `fetch`。
- **cadence prompt 指向新技能**：`读蓝图` 改指 `tide-blueprint-map`；补一句「外部证据须有出处」。
- **可观测判据**：KPI 槽位加 `external_evidence_cited`（本回合立的 change 中有几条引用了外部证据），让「工具配了但没用」可被发现。
- **验收含真机真用**：跑一轮真 proposer，它立的 change 里必须至少一条引用了**外部证据**（附 URL / GH 引用 / 蓝图条目路径），否则视同未配。

## Capabilities

### New Capabilities

- `tide-proposer-recon`: 提案岗的外部侦察能力面——三件内联技能（web/github/blueprint）的内容契约、eco-mcp-fetch 引用、topology 白名单同步、cadence 指向与「外部证据被引用」的可观测判据。

### Modified Capabilities

（无——`tide-coding-fleet` 的六岗编制与拓扑映射不动；本变更只扩提案岗的资源面与 prompt 指向，属增量。`fleet-bridge-rows` 的 face 裁剪不动。）

## Impact

- 数据/配置：`fleet-packs/tide/tide-coding-roles/manifest.json`（skills +3 内联、mcpServers +1、proposer mcpTools +1、cadence prompt 微调）；`fleet-packs/tide/tide-coding-fleet/template.json`（proposer 成员 KPI 槽位）+1。
- 代码：`paas-tide/server/tide-topology.js` 的 `TIDE_ROLE_TOOLS["tide-proposer"]` 增 `fetch`（与 manifest 同改）。
- 测试：`server/tide-topology.js` 的 validate 全绿（两处同改的证明）；新增夹具「proposer 声明 fetch 但 topology 未同步 → 红」负例。
- 发布：tide-coding-roles pack 版本 bump（内联技能是 pack 内容变更，必须走 facets 发布流）；`factory preset` 派生列表可能受影响（manifest 变更会改 install 面），需跑 `check-locales` 与 pack 校验。
- **Non-goals（明确排除）**：
  - 不给 proposer 配 Playwright/浏览器——那是 verifier 岗的活，配给 proposer 是工具面错配；
  - 不在 registry 注册 GitHub MCP server（`gh` CLI 已覆盖，MCP 只多一层包装）；
  - 不引入 Tavily/Brave/Serper 类搜索 API（需新 server 注册 + 部署，另立 change）；
  - 不把 `blueprint-author-mcp` 的写面（save/validate）给 proposer——立账只读蓝图，写草案是 Blueprint Studio 主人的手势。
