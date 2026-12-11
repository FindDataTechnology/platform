# Design

## Context

见 proposal.md — Why。机制事实（都查过代码）：

- **导出管线**：`scripts/plaza-export.mjs` 从三源（market listing / skills-catalog / mcp-catalog）摄入 → 标注 → 三道闸（G1 计数对账、G2 注释形状、G3 六 lint）→ 写 `catalog.json` / `llms.txt` / `materials/*.md` / `counts.json`。`CATEGORY_ENUM = ["pack","skill","mcp","facade","official-data"]`（line 122），版本 `CATEGORY_ENUM_VERSION = 1`。
- **物种枚举两处**：`facet/supply-catalog.js` 的 `SUPPLY_SPECIES`（7 种，`SUPPLY_SPECIES_VERSION=3`）与 plaza-export 的 `CATEGORY_ENUM`（5 种）——两者不一致且都版本化；本变更两处同 bump。
- **能力轴已在管线里**：`loadCapabilityDomains()` 读 `site-plaza/capability-domains.json` 只用于 llms.txt 的 markdown 段；**没投影成 catalog 条目**——这是最便宜的一个物种。
- **范式件数据源**：`packages/facet-components/schemas/capability-index.json`（9 条：6 组件 + 3 hooks；每条带 id/name/description/schemaPath/guidePath/version）+ `docs/for-agents/*.md`（whenToUse 素材）。导出时从工作区读（plaza-export 本地跑；CI 的 plaza-refresh 在公开快照里没有 npm 包——需退化策略，见 D4）。
- **领域数据源**：`web/public/domains.json`（16 域；visibility/dossier/evidence/label 五语齐全）。公开 catalog 排除 internal（当前 1 个 internal：gateway-m2m）。
- **外部技能**：`/api/extensions/external/search`、`/entry/:source/:slug`、`/install-preview` 已有完整 API（快照缓存 + stale-on-failure）；不进 catalog（安装语义不同）。
- **G2 形状**：brief + human 五语 + whenToUse + provenance 每条必填；新物种必须满足，否则导出失败。

## Goals / Non-Goals

**Goals:**
- catalog.json 一个面查全部：材料（已有 5 物种）+ 范式件 + 领域 + 能力轴（新增 3 物种）
- 新物种过同三道闸，零质量降级
- tide 岗位有协议技能会用它（判断表 + 三场景 + 真实命令）
- 真导出验收（计数 + 抽样形状 + 技能真查一次）

**Non-Goals:**
- 外部技能不进 catalog.json（独立 API + 安装语义）
- 不改三种数据源的内容（只读投影）
- 不做「自动生成产品方案」agent
- 不动 bench/facade/data-anchor 已有物种

## Decisions

### D1 三物种分开而不是合成「blueprint」一个物种

**选择**：`component` / `domain` / `capability` 三个独立物种。

**理由**：三源生命周期不同（npm 包版本 / 域目录与证据时效 / 平台叙事数据），各有独立来源与更新节奏；合成一个物种会把三种 provenance 塞进一个形状，G2 闸无从判。物种机制本来就是为「新品类扩展」设计的（plugin、bench-asset 两次先例）。

**备选**：单一 `blueprint` 物种带 type 子字段——被否（重载枚举值，违反既有纪律「新物种扩展枚举，不重载旧值」）。

### D2 whenToUse 从既有文档提炼，不手写新文案

**选择**：component 的 whenToUse 从 `docs/for-agents/*.md` 的「When to use / When NOT to use」段提炼首句；domain 的从 tagline + access；capability 的从 boundary。提炼做成投影器里的确定性规则（取首句 + 长度上限），不引入 LLM。

**理由**：whenToUse 是 G2 硬要求；手写会漂移，从既有文档提炼保证「说什么就是什么」。

**备选**：catalog 里留空——被否（G2 不过）。

### D3 投影器纯函数，导出管线只管编排

**选择**：`facet/supply-catalog.js` 增 `projectComponentEntries` / `projectDomainEntries` / `projectCapabilityEntries`——纯函数（输入源数据，输出 catalog 条目数组，带 dropped/coerced 计数，与既有 `projectFacadeEntries` 同形）。

**理由**：既有投影器全是纯函数 + 断言不修改入参；沿用同形可复用测试与纪律（形状不符 dropped 计数、不编造 id）。

### D4 CI 环境缺 npm 包时的退化

**选择**：plaza-refresh 在 GitHub 跑公开快照——快照里没有 `packages/facet-components`（npm 包在私有仓）。退化策略：component 投影器读不到源时输出空数组 + counts 注明 `componentSource: "unavailable"`，导出**不失败**（与「stale-on-failure 的诚实降级」同纪律）；live 导出（本机/facet 部署）全量。

**理由**：让整个导出因为一个新物种的源缺失而红是错的；缺源如实标注比编造好。

**备选**：把 capability-index 拷进公开快照——可以后续做，但本 change 不把「快照裁剪」这个独立问题缠进来。

### D5 协议技能放 tide pack 内联，不放宿主

**选择**：`tide-platform-map` 内联进 `tide-coding-roles` pack（与 tide 岗位一起分发），proposer 与 implementer 引用。

**理由**：客户拿到的是 pack，宿主技能不随 pack 走；协议技能必须和岗位同船。与 `equip-tide-proposer-recon` 的 `tide-blueprint-map` 关系：后者已在实施中（按 fleet-packs 团队蓝图口径写的）；本 change 的 4.x 负责把它升级/合并为 `tide-platform-map`，或在后者保留「团队蓝图」一节并新增「平台蓝图」四源一节（二选一，实施时按已落盘内容最小改动）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| G2 五语缺译（component 来自英文文档） | human.en 必填、zh-CN 从现有中文指南提炼；余三语允许如实缺省（G2 对缺译计数不红——与既有「缺译如实回退」纪律一致，实施时确认 G2 实际判据） |
| 新物种使 catalog.json 变大（+37 条） | 1072→1109，量级无感 |
| 与 equip-tide-proposer-recon 的技能重叠 | D5 明确合并策略：保留其已落盘的团队蓝图节，追加平台蓝图节 |
| plaza-refresh 的 CI 缺 component 源 | D4 退化策略，导出不失败 |
| 两处物种枚举漂移 | 本变更两处同 bump；加一条测试断言两处枚举一致（新增物种名集合相等） |

## Migration Plan

1. `supply-catalog.js` 三投影器 + 单测（形状/去重/缺源退化）。
2. `plaza-export.mjs`：CATEGORY_ENUM 扩展、G1 三源对账、接入三投影器。
3. 两处枚举版本 bump + 一致性测试。
4. `tide-platform-map` 技能正文 + pack 挂载 + 与 tide-blueprint-map 的合并处理。
5. 真导出（本机）验收：计数、抽样形状、notes 留档；llms.txt/infrastructure.md 同步检查。
6. 技能真查一次（客户场景）留档。
7. 归档。

## Open Questions

- G2 闸对「human 五语缺译」的实际判据要实施时确认（是失败还是计数？）——决定 component 物种能否只在 en/zh 上齐。若 G2 要求五语齐，则复用 domains.json 的 es/fr/ja 回退策略（既有数据就是这么做的：非中英槽位回退中文）。
