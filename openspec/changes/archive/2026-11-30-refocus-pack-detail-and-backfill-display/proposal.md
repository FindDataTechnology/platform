# Proposal

## Why

市场详情页（谦面独立站与壹座共用 `PackDetailPage`）当前把读者的三个首要问题埋掉了：**目标**（`manifest.promise`）根本不渲染；**能力域**（`domain`/`line`）不渲染，只有一张 `origin/visibility/scope` 的技术表；**智能体**在「构成」折叠区里，连 manifest 已带的 `description` 都被宿主映射丢弃。同时 146 个在架包中只有 25 个声明了结构化显示字段——已有的可选契约（`pack-display-format`）没有被用完。这是内部供给目录，应当达到自己的标准，并且读面要按标准呈现。

## What Changes

- **详情首屏重排**：hero 由「名称 + 一句话目标（promise）+ 你会得到（outcomes）+ 能力域 chips（domain/line）」组成；长 description 下移到 hero 之下。
- **智能体成为一等段落**：每位智能体以卡片呈现名称、一句话角色简介（`agent.description`，无则 persona 截一句）、A2A 标记与所带技能数；没有智能体的纯技能包整段省略。
- **能力按人话分组**：正文按 技能 / 工具 分组，技能行补上服务端已带的 `detail.description`；`origin/visibility/scope` 技术细节收进折叠，锚点与 testid 保留。
- **字段补齐（写面）**：为 146 个在架包补齐六个显示字段（`identity` / `promise` / `audience` / `outcomes` / `examples` / `domain`），逐条作者审阅后以作者身份发布新版本（版本不可变，v+1）；`domain` 走 `packs.domains` 列回填（有先例），不产生版本。
- **标准可对账**：发布面对「最新版本缺显示字段」给出告警（不拦截），运营面已有的缺口对账台作为补齐 worklist 继续生效。
- 不改变任何运行时契约：packId、技能名、MCP `registryName`、工具面、组闸与计费键一个不动。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `pack-marketplace`: 详情信息架构由「七段式」改为「首屏目标/能力域/智能体 → 你会得到 → 能力分组 → 构成规格书」；承诺、能力域与智能体 SHALL 先于构成规格书呈现。
- `pack-display-format`: 详情读面 SHALL 渲染 `promise` / `domain`；领域 chip 的标签来自声明词表；最新版本缺任一显示字段时发布面给出可对账的告警（不拦截）。

## Impact

- 前端（共享组件）：`web/src/components/packs/PackDetailPage.tsx`、`CapabilitySection.tsx`、`pack-sections.ts`；五语 locale（`web/src/locales/*/common.json`）。谦面壳 `facet/web/src/App.tsx` 无需改（共用同一组件）。
- 后端：`gateway/packs.js`（发布告警、详情投影已带字段，无需新端点）、`lib/pack-manifest.js`（校验已存在）。
- 数据：`packs.db` 的 `packs.domains` 列回填；`pack_versions` 追加新版本行（离线迁移脚本，逐包审阅、dry-run、可对账）。
- 测试：详情页 e2e 断言随首屏顺序调整；新增显示字段渲染与降级链用例。
- 兼容：不写显示字段的旧 manifest 仍按既有降级链渲染，逐字节不变（`pack-display-format` 兼容不变量继续成立）。
