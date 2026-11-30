# Design

## Context

- 详情页是**一份共享组件** `web/src/components/packs/PackDetailPage.tsx`，谦面独立站（`facet/web/src/App.tsx`）与壹座（`pages/AgentPackDetailPage.tsx`）消费同一份源码与 token；谦面壳为一层 `Container` 薄壳。
- 显示字段的校验与形状已由 `lib/pack-manifest.js` 与 `specs/pack-display-format` 定义；运营面已有缺口对账台（`/api/packs/curation/display-gaps`，`facet/web/src/CurateView.tsx:583`）。
- 版本不可变：`promise` / `outcomes` / `examples` 只存在于 `pack_versions.manifest`；`packs.domains` 是可变的列（回填先例：`scripts/migrate-pack-domains.mjs`）。
- 线上现状（三页 146 个包实测）：显示字段 25/146、domains 47/146、agents>0 40/146；作者 125 个为 `aloadtree@gmail.com`，其余 21 个为测试/种子账号。
- 目录里 MCP 能力行对匿名读者是 opaque 占位（`name: null`），技能行带 `detail.description`。

## Goals / Non-Goals

**Goals**
- 首屏让读者一眼读到：目标、能力域、智能体；技术细节退到可折叠处。
- 把六个显示字段补齐成目录标准，且由作者逐条审阅，不用模板代写。
- 不改任何运行时契约（安装/计费/工具面/技能名一行不动）。

**Non-Goals**
- 不新增显示字段、不改 `pack-display-format` 的形状与上限。
- 不做五语补齐（`PACK_OFFICIAL_EN_GATE` 保持默认关闭）；本次只写 zh 主轨。
- 不改运营面「不代写、不预填」原则——回填是作者本人行为，不是运营台功能。

## Decisions

### D1 首屏结构：目标 / 能力域 / 智能体先行
在 `PackDetailPage` 的 `<header>` 之后插入三块，并重排后续段落：
`hero`（名称+目标+你会得到+能力域 chips+可数信号）→ `agents` → `capabilities`（分组）→ `deeds` → `guide/examples` → `构成` → `boundary` → `versions`。
左侧章节导航与内容锚点由 `sectionsFor()` 一并扩出 `agents` 与 `capabilities`，保持「导航有项 ⇒ 内容有锚点」的反向不变量。
**备选**：只改 hero、不动顺序。否——承诺若仍在「构成」之后，读者看到的仍是先规格书后价值。

### D2 承诺与能力域读法
- `promise`：`manifest.promise` → `description` 首句（整词截断，与 `PackCard` 共用 `firstSentence`）。
- 领域 chips：`manifest.domain ?? pack.domains`，标签取 `/api/packs/facets` 的 `domains[].label`（`getFacets` 已存在）；读不到词表时**省略 chips**，不回显原始 slug（spec：不显示 slug）。
- 线作为第二个 chip 来源：`pack.lineLabel`（服务端已投影），缺省省略。
**备选**：硬编码 slug→中英标签表。否——词表是服务端唯一真源，硬编码会在新增领域时撒谎。

### D3 智能体卡片
宿主当前把 `manifest.agents[].description` 丢掉了（`PackDetailPage.tsx:442`）。改为透传并渲染：名称 + `description`（无则 `persona` 首句）+ A2A 标记 + `resources.skills.length`。
纯技能包（无 agents）整段不渲染，不放空态。
**备选**：复用 `AgentSpecSheet` 的完整角色桶。否——那是「逐项细看」的规格书，首屏要的是名单。

### D4 能力分组：人话优先
新增 `CapabilityOverview`（读 `pack.capabilities`）：
- 按 kind 分组；技能行渲染 `detail.description` 截断一句；MCP 行渲染名称（非 opaque 时）或「由提供方维护」。
- `origin/visibility/scope` 三轴移入 `<details>`「技术细节」，既有 testid 与锚点 `capabilities` 保留。
**备选**：保留现有 `CapabilitySection` 另开一段。否——同一份数据出现两张表，读者要自己对齐。

### D5 写面回填：新版本 + 列更新，离线脚本
新增 `scripts/backfill-pack-display.mjs`，两步：
1. **plan（默认 dry-run）**：读 `packs.db`，对每个包取最新 manifest，合并「审阅文件」中的显示字段；用 `lib/pack-manifest.js` 的同一校验器逐条校验；输出 worklist（逐包：已声明 / 待补 / 校验失败）。
2. **apply**：在同一事务里为每个包插入 `version+1` 的 `pack_versions` 行（manifest 已合并，`author_email` 保留原值，`published_at` 取执行时刻），并 UPDATE `packs.domains`（仅 NULL 或空的行）。
**约束**：内容来自代码库里逐包审阅的 `scripts/data/pack-display/<packId>.json`（zh 主轨），脚本**不生成文本**；缺审阅文件的包不进 apply，只留在 worklist。
**备选 A**：走 `/api/packs` 逐个发布。否——121 次线上调用、且 21 个包作者不是当前登录身份，会撞「Only the pack author may publish new versions」。
**备选 B**：给 API 加管理员越权发版。否——为一次性数据操作引入永久特权面。
**备选 C**：新增可变 display 覆盖表。否——出现第二份显示真源，安装面重校验失效。

### D6 发布告警不拦截
`collectPublishVerdict` 之后追加一个非阻断的 `displayGaps` 字段进 publish 响应（复用 `display-gaps` 的判定函数，抽到 `lib` 供两处调用）。不新增拒绝分支，不改 `verdict` 的次序语义。

### D7 兼容与测试
- 不写显示字段的旧 manifest 走既有降级链，投影逐字节不变。
- 更新详情页 e2e：首屏顺序、promise 渲染、领域 chips、智能体简介、纯技能包无智能体段、技术细节折叠。锚点/testid 只增不改。
- `scripts/test-pack-taxonomy.mjs` 与 `display-gaps` 判定复用同一函数后补一条一致性用例。

## Risks / Trade-offs

- [121 次可见版本 bump] → 每个审阅文件就是一页变更说明；版本历史如实增加；不做静默原地改。
- [21 个非自有作者包] → 保留原 `author_email` 插入版本行（作者不变，只是回填）；若审阅时判定是测试残留，单独列出、不进 apply，由人决定是否 `unlisted`。
- [词表端点不可用导致 chips 消失] → 按 spec 省略而非回显 slug；首屏其余内容不受影响。
- [首屏重排破坏依赖 description 位置的断言] → 一并更新断言；保留 `data-testid` 与锚点。
- [离线写库与 WAL] → apply 前停 facet pod（单副本）；先 `cp` 出库、apply、`cp` 回；脚本对已存在的 `(pack_id, version)` 幂等跳过。

## Migration Plan

1. 合读面改动（前端 + 发布告警），既有包降级链不变，可独立上线。
2. 填充审阅文件（逐包），先对 5 个代表包 apply 到测试库验证。
3. 对生产 `packs.db` 执行 plan → 人工核对 → apply；`domains` 列与版本行一并落盘。
4. 运营面对账台缺口归零即为验收；回滚 = 删除新增版本行 + 恢复 `domains` 列（apply 输出精确的 id/version 清单）。

## Open Questions

- 21 个非自有作者包中哪些应保留：在回填阶段逐个判定，不进首个 apply 批次。
