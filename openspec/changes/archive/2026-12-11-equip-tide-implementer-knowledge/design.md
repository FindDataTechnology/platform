# Design

## Context

见 proposal.md — Why。事实基线：

- implementer 当前：1 技能（tide-openspec-workflow）+ fd-memory 3 工具 + toolFace=code；persona 518 字，含簇内白名单、单文件红绿、git add 纪律、不合并 main、独立 worktree——**这些是 general 纪律**，但没有指向本仓特有的规矩。
- 本仓特有规矩的权威散在三处：`AGENTS.md`（工作区规则，章节标题稳定如「Gotchas」「出片与验收」「多会话并发写同仓」）、`constraints/*.md`（5 条硬约束）、`docs/runbooks/*.md`（19 篇）。facet-components 包的契约在 `packages/facet-components/schemas/capability-index.json` + `docs/for-agents/*.md`。
- 一周内真实踩坑五形态（proposal 已列）全部可从上述权威里找到规则——知识存在，只是实施岗不知道去哪找、何时该找。
- 同 pack 的并行在途：`equip-tide-proposer-recon`（skills[] +3 件 proposer 技能，已落工作树）、`platform-blueprint-catalog`（skills[] +tide-platform-map，lane 在跑）。manifest.json 同文件——合并策略见 D4。

## Goals / Non-Goals

**Goals:**
- 三件技能（repo-discipline / constraint-reflex / components-contract）作为**索引+反射表**进 pack
- persona 补开工前置与阻塞信号对齐
- 指针有效性可机检（章节标题 grep）
- 真跑验收：至少一条纪律实际生效的证据

**Non-Goals:**
- 不复制权威源正文（防第二份真源）
- 不加新 MCP（本岗不需要）
- 不改其他五岗 skills
- 不改 toolFace=code 语义

## Decisions

### D1 技能是「索引+反射表」，不是第二份规则书

**选择**：每件技能每条规则三列：**违规现象 → 正确做法 → 判据源指针**（文件+章节标题）。判据命令能给的给（如 `node --test scripts/test-unit-shard-coverage.mjs`）。

**理由**：AGENTS.md 是活文件，每月在变；复制正文必然漂移（本仓已有「根副本=正本+出处行」的既有纪律，技能遵循同款）。指针给到章节标题级，标题改名时有效性检查能抓到。

**备选**：复制 AGENTS.md 摘要进技能——被否（第二份真源）。

### D2 五条约束做成「触发反射」而非「全文转述」

**选择**：`tide-constraint-reflex` 每条给「什么时候会踩（触发场景）/ 看到什么信号 / 停手做什么」，规则正文仍在 `constraints/*.md`。

**理由**：约束文件是判断纪律（如「判据必须先在真实数据上触发」），实施岗不需要背诵定义，需要的是「遇到 X 信号时停手查 Y」。

### D3 components-contract 单列一件而不并入 platform-map

**选择**：使用姿势（不 fork、schema 校验、CSS 变量）与查询面（catalog 有什么可拼）分属两个技能，互引一行。

**理由**：使用姿势是**每次写 UI 都要用的开关**，查询面是**立项时才用的检索**；两件技能的读取时机不同（platform-map 在 plan 阶段，components-contract 在 coding 阶段）。合并会让实施岗在每次写组件时被迫重读 catalog 查询章节。

### D4 与在途 change 的合并顺序

**选择**：本 change 排在其后（proposer-recon 与 platform-catalog 先落），或并行但 manifest 改动按序合（先落者入库，后者基于其 HEAD 追加 skills[]）。三者的 skills 条目零内容重叠，冲突只可能在 JSON 结构缩进——合并时以「两边 skills 各自 append」为准，不重排既有条目。

**理由**：同文件在途三改，顺序合并是唯一安全解；条目零重叠使合并机械可行。

### D5 指针有效性做成脚本

**选择**：`scripts/check-skill-pointer-validity.mjs`（或并入既有 check 族）：遍历技能正文中的「文件+章节标题」指针，grep 源文件确认标题存在；失效即报。

**理由**：不做这个，AGENTS.md 改章节名后技能指针会静默腐烂——这就是「闸的取样面」教训的直接应用（指针也是一种契约）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 技能太长挤占实施岗上下文 | 每件 ≤70 行；三件合计 ≤200 行（对比 persona 518 字） |
| 指针腐烂 | D5 脚本 + CI |
| 与在途 change 的 manifest 合并冲突 | D4 顺序合并，条目零重叠 |
| 技能与实际仓规漂移（技能说了但仓规改） | 技能只引指针不抄正文，漂移面缩小到指针有效性 |
| 实施岗忽略技能（声明了不读） | persona 写开工前置；真跑验收抽查一条纪律生效 |

## Migration Plan

1. 写三件技能正文（≤70 行/件），指针全部指向真实章节标题。
2. 指针有效性脚本 + 首跑（对现有指针全绿）。
3. pack manifest：skills[] +3、implementer skills 引用、persona 补前置与阻塞信号对齐。
4. 夹具：只改 manifest 不加引用 → 现有 pack 校验是否报（skills 引用非必需；这属于「声明了但没挂」，需在指针脚本或独立检查里加一条「技能声明了但无岗位引用 → warn」）。
5. 真跑一轮 implementer，抽一条纪律生效证据。
6. 归档。

## Open Questions

- 「技能声明了但无岗位引用」是否需要硬闸——现有 `validateTideTopology` 只查 role↔skill 交集非空，不查孤儿技能；本 change 以 warn 起步，升级另议。
- 三件技能的「何时读」粒度（开工必读 vs 按任务类型按需）——persona 写「repo-discipline 与 constraint-reflex 开工必读、components-contract 做 UI 任务时读」，若实测上下文压力大再收窄。
