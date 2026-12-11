# Proposal

## Why

tide 不只内部用：客户可以基于 tide 快速构建各种产品。要让 agent 为客户构建得又快又对，它必须先知道**平台蓝图**——这个平台有什么、遵循什么原则、能借什么。这份知识今天散在四个互不相连的地方，tide 的岗位一个都不知道：

| 知识层 | 现状 | 机器可读面 |
|---|---|---|
| **范式件（facet-components）** | 完整：6 范式组件 + 3 hooks + 9 JSON schema + 7 agent 指南 + capability-index | ❌ 只存在于 npm 包内，无网络面。tide worker 不知道它的存在 |
| **领域（业务解决方案）** | 完整：16 域，带 dossier（problem/outcomes/faq/solves）、evidence 时效、visibility、demo 入口 | ❌ 静态 `domains.json` 挂在三面 UI，无 MCP/网络读面 |
| **平台能力轴** | 完整：12 能力域（4 cluster，带 summary/boundary/entry） | ⚠️ 只在 `llms.txt` 导出的 markdown 里，不在 `catalog.json` |
| **平台材料总目录** | 完整：1072 条（162 packs / 112 skills / 32 MCP / 33 facades / 733 数据锚），每条带 `whenToUse` + 五语 human + provenance | ✅ `agent.finddatatech.cloud/catalog.json` 已是标准机器面 |
| **外部生态（skillhub/smithery）** | 完整：搜索/详情/安装预览 API + 快照缓存（stale-on-failure） | ❌ 只在 壹座 UI 后面（`/api/extensions/external/*`，匿名不可达） |

**tide 岗位技能实查**：`tide-coding-roles` 六岗的 skills 里 `catalog.json`、`capability-index`、`domains.json`、`external` 全部零命中——tide 的 worker 为客户造产品时，**不知道平台已经有什么可拼、有什么领域规则要守、有什么现成材料可复用、外面能借什么**。

这不是「再造一个聚合器」的问题——`catalog.json` 已经是一个跑着的标准面（1072 条、五语、whenToUse、provenance、G1/G2/G3 三道导出闸）。缺的是两件事：
1. **面不全**：三类关键知识（范式件、领域、外部技能）不在这个面上；
2. **没人教 tide 用它**：岗位技能零引用。

## What Changes

- **`catalog.json` 补三种物种**（沿用既有的「新物种扩展枚举 + 版本 bump」机制，`CATEGORY_ENUM_VERSION` 1→2）：
  - `component`：来自 `facet-components` 的 capability-index（9 条；brief 用 description，whenToUse 从 agent 指南提炼，provenance 指向 npm 包版本）——**新投影器 `projectComponentEntries`**，数据源是 `packages/facet-components/schemas/capability-index.json` + `docs/for-agents/*.md`；
  - `domain`：来自 16 域 `domains.json`（brief 用 dossier.problem，whenToUse 用 tagline + access，provenance 带 evidence.checked_at）——**新投影器 `projectDomainEntries`**；
  - `capability`：来自 12 能力轴 `site-plaza/capability-domains.json`（已在管线里读，只差投影进 catalog）——**新投影器 `projectCapabilityEntries`**。
  - 外部技能（skillhub/smithery）**不进 catalog.json**——它们是「可安装的第三方能力」，安装语义不同（需 consent、有审校状态），且实时搜索是独立 API。改为在 below 的协议技能里给出 `/api/extensions/external/search` 的读法与「先搜外部、再确认、再安装」的纪律。
- **一个协议技能 `tide-platform-map`**（内联进 `tide-coding-roles` pack，替代此前 proposal 里的 `tide-blueprint-map` 定位）：教 tide worker 造产品前查四源——`catalog.json`（材料+范式件+领域+能力轴）、`capability-index` 细节（需要组件 schema 时去 npm 包读）、外部货架 API；每源给出「什么时候查哪源」的判断表与三个典型场景（造新界面 → component 物种；造数据产品 → domain 物种；找现成能力 → pack/skill/mcp 物种）。
- **六岗 skills 引用**：至少 proposer 与 implementer 挂 `tide-platform-map`（提案岗找缺口、实施岗找可复用件）。
- **修改已立 change 的措辞**（不改它们的行为面）：`equip-tide-proposer-recon` 的 `tide-blueprint-map` 技能定位改为指向本 change 的 `tide-platform-map`（若其已实施，则本 change 的 4.x 负责把两技能合并或让前者引用后者）。

## Capabilities

### New Capabilities

- `platform-blueprint-catalog`: 平台蓝图面——三种新物种（component/domain/capability）进 catalog.json 的投影契约、导出闸扩展、与 tide 岗位的消费协议（`tide-platform-map` 技能四源查询纪律）。

### Modified Capabilities

- `supply-catalog`: 物种枚举扩展（`CATEGORY_ENUM_VERSION` 1→2，新增 component/domain/capability）；导出清单与计数（counts/llms.txt/infrastructure.md）随物种扩展。

## Impact

- **代码**：`facet/supply-catalog.js`（三个新投影器 + 物种枚举）；`scripts/plaza-export.mjs`（CATEGORY_ENUM 扩展、G1 计数对账加三源、G2 注释形状对全部新条目生效）；`site-plaza/capability-domains.json` 已存在无需改。
- **数据源**：`packages/facet-components/schemas/capability-index.json`（npm 包内，需拷贝或读构建产物）、`web/public/domains.json`、`site-plaza/capability-domains.json`。三源都在本仓，导出时从工作区读，不进运行时依赖。
- **pack**：`tide-coding-roles` 增内联技能 `tide-platform-map`（≤80 行），proposer/implementer `resources.skills` 挂引用；pack 版本 bump。
- **测试**：三投影器单测（形状/去重/计数）；`plaza-export` 的 fixture 测试扩展（三物种 fixture）；G2 对新物种的形状闸。
- **发布**：`catalog.json` 在下次 plaza-refresh 后带新物种（计数从 1072 起涨）；`llms.txt`/`infrastructure.md` 同步。
- **与在途关系**：`equip-tide-proposer-recon`（已在该实施中，gate ready）——若其 `tide-blueprint-map` 已落盘，本 change 的 4.x 做合并引用，不重复写；`blueprint-authoring-skills`（根 openspec，未实施）的 brainstorm 目标改为「客户产品共创」时也引用本 change 的查询面。
- **Non-goals**：外部技能不进 catalog.json（独立 API，实时搜索驱动）；不做「自动生成产品方案」的 agent（本 change 只给知识面，构建决策仍归岗位）；不改 domains.json 与 capability-index 的内容（只读取投影）。
