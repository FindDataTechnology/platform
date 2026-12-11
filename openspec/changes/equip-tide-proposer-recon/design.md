# Design

## Context

见 proposal.md — Why。三条机制约束决定实现形状（都查过代码）：

- `lib/pack-manifest.js:2365`：pack `skills[]` 是内联数组（name/description/content），`agents[].resources.skills` 只能引用 pack 自己声明的（`module_bad_skill_ref`）。宿主技能（web-access/ego-browser/graphify）不可直达 → 精简版内联是唯一路。
- `lib/pack-manifest.js:555-561`：pack MCP 条目禁 `url/command/args/env/headers/config` —— 只能 `registryName` + `allowTools`，且 registryName 必须在 pack 的 `mcpServers[]` 里声明。
- `server/tide-topology.js:37`：`TIDE_ROLE_TOOLS` 是 duty-level 上限，`validateTideTopology`（:155-160）对每个声明叶做子集检查，超面报 `TIDE_ROLE_MCP_TOOLS_WIDEN`。同时 pack 级 `allowTools` 也要包含该叶（:146）。

市场目录（`market-catalog.json`，30 servers）实测：无 playwright、无 GitHub、无 Tavily/Brave/Serper；可用的外部抓取只有 `eco-mcp-fetch`（官方 mcp-server-fetch，工具叶 `fetch`）。

## Goals / Non-Goals

**Goals:**
- proposer 拿到「读蓝图 / 搜网页 / 查 GitHub」三类侦察能力，且都有可写进 skill 的操作口径
- 技能内联、零新 server 注册、零新构建通路
- topology 与 manifest 双处一致有机检（validate 必须抓只改一处的漂移）
- 「工具真被用上」有验收（外部证据引用 + KPI 槽位）

**Non-Goals:**
- 浏览器（playwright/ego）不给 proposer（verifier 岗的活）
- 不在 registry 新注册 GitHub MCP / 搜索 API server（gh CLI 已覆盖 GitHub；搜索 API 另立 change）
- blueprint-author 写面（save/validate）不给 proposer
- 不改 fleet-bridge-rows 的 face 裁剪语义

## Decisions

### D1 三件技能内联而非引用宿主技能

**选择**：在 pack manifest 内联 `tide-recon-web` / `tide-recon-github` / `tide-blueprint-map` 三件技能（各 30-60 行正文）。

**理由**：pack 校验只允许引用自己声明的技能；宿主技能不可直达；内联同时让技能随 pack 版本走、跨机器一致。

**备选**：放宽 pack 校验允许外部技能引用——被否（那会掀起供应链与审校问题，正是 pack 设计的护栏）。

### D2 eco-mcp-fetch 是唯一 MCP 新增

**选择**：mcpServers 增 `eco-mcp-fetch`，proposer mcpTools 增 `fetch`。这是唯一的 MCP 面变化。

**理由**：registry 里现成、MIT、由网关托管；给「抓一页 URL 看内容」这类侦察一条不依赖 harness 的路（doubao 的 WebFetch 支持不确定）。

**备选**：注册 playwright/GitHub/搜索——被否（新面、部署、审批成本远超收益）。

### D3 GitHub 靠 gh CLI + 技能，不靠 MCP

**选择**：`tide-recon-github` 技能把 gh 与 git 的命令矩阵写死（远端核验纪律的命令模板）。

**理由**：proposer 的既有纪律本来就要求对远端 main 核验；gh 已装；Bash 工具面直接可达。技能的作用是把「什么时候用 gh api / gh search / ls-remote」从个人经验变成可执行口径。

**备选**：GitHub MCP——被否（包装层，收益低）。

### D4 蓝图技能只讲读，不讲写

**选择**：`tide-blueprint-map` 教 proposer 从 `fleet-packs/*/blueprint.json` 与相关 manifest 抽取产品上下文；不涉及 save/validate。

**理由**：立账岗只读取信息；写草案是 Blueprint Studio 主人手势（blueprint-author-mcp 刻意窄：drafts_list/validate/save，且走 loopback bridge，只有同机可达）。

### D5 双处一致靠 validate，不新造闸

**选择**：直接复用 `validateTideTopology`；tasks 的验证步骤是「改一处→红、两处齐→绿」的夹具双书。

**理由**：机制已存在且被 cast gate 调用；新造闸就是第二份真源。

### D6 KPI 槽位 + 真跑引用作为「用上了」的判据

**选择**：`external_evidence_cited` 槽位 + 真跑验收（产出 proposal 含出处）。

**理由**：只声明技能不证明使用；槽位让每回合可观测，真跑让变更验收不可造假。0 是合法值（诚实报 0 不算失败），但真跑验收必须至少一条非零。

**备选**：只声明不验收——被否（正是「配了但没用」的盲区）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 内联技能内容与宿主技能漂移（如 web-access 升级） | 技能只写纪律与命令模板，不复制实现；每件 ≤60 行，升级时人工过一眼 |
| eco-mcp-fetch 依赖网关 token 可用 | 技能里写明「gateway token 不可用时降级为 curl/WebFetch」；fetch 失败不阻断立账 |
| pack 变更触发 facets 发布流 | 按既有 pack 版本 bump 流程走；install 面跑 check-locales 与 pack 校验 |
| KPI 槽位被错报 | 「如实」写进技能与 spec；评估时对 notes 抽查 |
| 蓝图 JSON 结构演化 | 技能只引用稳定字段名（boundary/scenes），不复制样例 |

## Migration Plan

1. 写三件技能正文（内联进 manifest）。
2. manifest：mcpServers +1、proposer mcpTools +1、skills 引用 +3。
3. topology：`TIDE_ROLE_TOOLS["tide-proposer"]` 增 `fetch`；跑 validate 双处一致。
4. fleet template：proposer KPI 槽位 +1；cadence prompt 微调。
5. 夹具双书：只改 manifest → 红；两处齐 → 绿。
6. 真跑一轮 proposer，验证产出引用外部证据；notes 留档。
7. pack 版本 bump；归档。

## Open Questions

- eco-mcp-fetch 在 cell 部署里对 pack 安装是否默认可达（gateway token 供给）——实施第一步先实测一次 fetch 调用；不可达则技能降级路线（curl/WebFetch）为主，MCP 引用保留但不作为验收依赖。
