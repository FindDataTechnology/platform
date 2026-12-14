---
stories:
  - S-story-status-one-screen
  - S-story-traceable-to-change
  - S-blueprint-coauthor-draft
---

# Proposal

## Why

用户要的是「蓝图驱动开发（BDD）」：以产品蓝图、用户故事、用户价值为核心进行开发，人只关注这些，执行与验证由 AI 完成，人可随时介入管理。现状能动但不能成链：

1. **没有产品蓝图这个工件**——本仓有两种「蓝图」：团队蓝图（fleet-packs 九段，描述队伍怎么组成）与平台能力图（catalog.json，描述平台有什么可拼）。**描述「为什么造这个产品、给谁、做成什么样」的产品蓝图不存在**。
2. **没有用户故事层**——OpenSpec 的 WHEN/THEN 场景只活在 change 的 spec delta 里（churn 一次就归档），没有跨 change 持久的「用户故事」对象；故事与 change 的**关系**也无处记录（实查：`related_changes` 类字段零命中，task_ledger 只有 `change_id` 单向）。
3. **验收判据的单元是 task 不是 story**——gate 四项检查（file-whitelist/ci/acceptance/openspec）判 task；「这个用户故事到底验没验过」没有一处回答。
4. **人机共创的语法已经存在但没接**——`conversational-build`（多轮结构化草稿 + 人确认是唯一写门 + 可追溯来源）与 `studio-ai-drafting`（AI 起草=加速器非自动化）是全仓已在执行的共创纪律；产品蓝图的共创**必须复用这套语法，不另造**。

## Stories

本 change 服务产品蓝图 `product-blueprints/yizuo.yaml` 的三条用户故事（两侧登记只写 id，不复述内容）：

- `S-story-status-one-screen` — 一屏看到故事状态的面板
- `S-story-traceable-to-change` — 故事 ↔ change 双向反查
- `S-blueprint-coauthor-draft` — 共创草稿，采用前文件不变

蓝图侧 `user_stories[].links.changes` 已登记本 change；`node scripts/check-product-blueprint.mjs changes --strict` 核对两侧一致。

## What Changes

- **产品蓝图工件（YAML）**：`blueprints/<product>.yaml`，机检 strict。结构：`vision`（一句话价值）/ `problem` / `outcomes[]` / `roles[]`（谁用）/ `out_of_scope`（明确不做什么）/ `user_stories[]`（见下）。蓝图生命周期长于 change，独立于 `openspec/changes/` 存放。
- **用户故事结构（蓝图内嵌）**：每条 story 含 `id`、`as_a / i_want / so_that`（价值三元组）、`acceptance[]`（**Given/When/Then 场景**，即 BDD 判据）、`links.changes[]`（多对多关系，见下）、`status`（draft/ready/verified/blocked）。
- **story ↔ change 多对多关系台账**：一个 change 可以关注多个 story，一个 story 也可以由多个 change 落地。关系**双向登记**：蓝图侧 `user_stories[].links.changes[]` 写 change id；change 侧 proposal 的 `## Stories` 段写 story id（外加机器可读的 `stories:` 新 frontmatter 字段）。**关系是强制的**（新 change 必须有至少一个 story 或显式 `story: none` 加理由），但**解耦的**（双方都不复述对方内容，只写 id）。
- **故事级 gate 聚合（不改 gate 本体）**：现有 task 级四项检查不动；新增**聚合层**——story 的 `status=verified` 当且仅当：其所有关联 change 的 gate 全部 pass 且该 story 的每条 Given/When/Then 场景各有证据（证据来源 = change 的 acceptance 或 story 层的独立 probe）。聚合器是纯函数，读台账 + 蓝图 YAML 计算。
- **人机共创协议（复用 conversational-build 语法）**：蓝图的创建与修订走同一套构建对话——AI 按蓝图模板提问、每轮产出结构化草稿、人逐字段采用/改写/驳回，**人确认是唯一写门**。另两条进入通道：人直接编辑 YAML（机检 strict）；agent 提议新故事进提案箱（提案岗发现缺口 → 人确认后写入蓝图）。
- **管理面 = dashboard（吃自己的狗粮）**：facet 新增 `/blueprints` 页，用 facet-components 的 `DashboardGrid` + `DataTable` + `FilterBar` + `KPIRow` 组成：KPI（故事数/verified 比例/blocked 数）、故事表（状态/关联 change/证据链接）、筛选（按状态/角色/领域）。**MUST NOT 手搓表格与卡片**（这是 facet-components 范式层的第一块真实产品面）。
- **CLI 薄面**：`tide blueprint list|show <story>` 读同一份 YAML + 台账做聚合（给 agent 与终端用）。

## Capabilities

### New Capabilities

- `product-blueprint`: 产品蓝图工件契约——YAML 结构（vision/problem/outcomes/roles/out_of_scope/user_stories）、strict 机检、生命周期独立于 change。
- `user-story-acceptance`: 用户故事契约——价值三元组 + Given/When/Then 验收场景 + 故事级状态机（draft/ready/verified/blocked）与故事级 gate 聚合（task 级 gate 之上的纯函数聚合）。
- `story-change-relation`: story↔change 多对多关系台账——蓝图侧与 change 侧双向登记、机器可读、新 change 无 story 必须有显式豁免理由。
- `blueprint-coauthoring`: 蓝图人机共创协议——复用 conversational-build 语法（多轮草稿+人确认唯一写门+可追溯来源），三条进入通道（共创/直接编辑/agent 提议）。

### Modified Capabilities

（无——`conversational-build` / `studio-ai-drafting` 的语法契约原样复用，不修改；`action-gate` 不动。）

## Impact

- **新工件位置**：`blueprints/<product>.yaml`（建议根目录，与 fleet-packs/blueprints 区分；命名待定，可能是 `product-blueprints/`）。
- **代码**：蓝图校验器（`scripts/check-product-blueprint.mjs` 或等效，strict 模式）；故事级聚合器（纯函数 + CLI）；`tide blueprint` 子命令；facet `/blueprints` 页面（用 facet-components）；change 模板加 `stories:` 字段与 `## Stories` 段。
- **与在途关系**：`platform-blueprint-catalog`（已立）给蓝图提供「领域/能力轴/范式件」引用源——蓝图 YAML 的 `uses.domains[]`/`uses.components[]` 直接查 catalog 物种；`equip-tide-proposer-recon` 的提案岗是「agent 提议新故事」通道的提议方。
- **Non-goals**：不改 tide gate 本体（故事级是聚合层）；不把蓝图塞进 openspec change 目录（生命周期不同）；不手搓 dashboard（必须用 facet-components）；不做多产品组合视图（v1 单产品蓝图）。
- **风险**：`conversational-build` 的语法是 Chat 发起的构建对话——蓝图共创要确认它能否产出 YAML 形态（而非三桶形态）；若不能，需要在该语法内加一个新「构建面」，实施第一天先验证。
