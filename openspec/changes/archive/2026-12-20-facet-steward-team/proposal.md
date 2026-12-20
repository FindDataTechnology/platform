---
stories: [us-steward-official-starter, us-steward-team-discovery, us-steward-team-info, us-steward-work-plan, us-steward-advice-system-tasks, us-steward-three-layer-interface, us-steward-digital-twin-brain]
---

## Stories

- us-steward-official-starter
- us-steward-team-discovery
- us-steward-team-info
- us-steward-work-plan
- us-steward-advice-system-tasks
- us-steward-three-layer-interface
- us-steward-digital-twin-brain

# Proposal: facet-steward-team — facet 主理人团队（用户自带的第一个智能体团队）

## Why

facet 今天没有一支「用户自带的第一个智能体团队」：官方 starter 序列是六支成品团队 + Builder 建队队，首启只有「起一队 / 造一个专家 / 直接聊」三岔，用户要自己逛市场找团队、自己读驾驶舱核对状态、自己排计划盯进度。`team-steward` 只是壹座的一个只提案不写的单人格常驻主理人，`personal-staff-fleet` 是内部种子（非公开），Builder 建队队只负责造队。于是「发现团队 → 安装 → 了解 → 统筹 → 建议 → 分身大脑」这条链没有一个团队级承接者。

要建的是 **facet 的新智能体团队「主理人团队」**——用户的管家团 / 秘书团 / 智囊团：帮用户发现并安装系统已有的智能体团队、了解各团队的信息、统筹安排工作计划、给带证据的建议、告知系统任务，并作为个人数字分身的大脑（本期做可测的「全景记忆 + 偏好 + 委托」基础，不做训练 / 微调）。交互三层全包：对其他智能体团队（接活 / 派活 / 收结果）、对主用户（澄清 / 拍板 / 汇报 / 升级）、其他协调事项。蓝图 = `product-blueprints/facet-steward-team.yaml`（v1，7 故事 / 22 AC，用户 2026-12-19 拍板定稿）。

## What Changes

- **官方 starter 种子「主理人团队」**：`docs/fleet-templates/facet-steward-team.seed.json`——五岗（主理人 / 寻队官 / 计划官 / 军师 / 书记），全部 self-carried `pack-preset`（1:1），全被动岗（无 cadence），编排边 `dispatch×4`（主理人 → 四岗）+ `report×4`（四岗 → 主理人）；入官方 starter 序列新增的「自带」类目（`web/src/lib/packGuides.ts` 的 `STARTER_TEAMS` 增 `role: "steward"`、`HelpDialog.tsx` 标签、守恒测试与教程对齐）。
- **契约层模块（纯函数，不接数据库 / 不写台账）**：
  - `lib/steward-team-contract.js`——三层交互统一入口与拍板纪律（接活入园、派活/收结果、对主用户澄清/拍板/汇报/升级；拍板项 2–6 个结构化选项 + 证据，未拍不代拍）。
  - `lib/steward-team-discovery.js`——发现并推荐系统已有团队（候选带名称/定位/岗位/凭据/来源；无匹配如实说；未确认零安装）+ 团队信息读面（真实读数、失败如实说、陈旧标 `as_of`）。
  - `lib/steward-work-plan.js`——目标 → 可查计划（任务 / 负责团队或岗位 / 时间 / 依赖）；缺依赖逐条点名；偏离时 2–6 个结构化选项。
  - `lib/steward-advice.js`——系统任务与待拍板清单（来自真实台账）+ 建议必带可回查证据（不足不凑）+ 改动建议只入拍板队列。
  - `lib/steward-twin.js`——数字分身大脑：全景记忆召回引用、缺项标「未采集」不臆测、委托状三态（未配置域 = advise；act-notify 执行并通报；越权拒并记审计）。
- **测试**：`scripts/test-facet-steward-team.mjs`（种子/序列守恒）+ `test/steward-team-*.test.mjs` 五支契约单测；既有 `scripts/test-official-starter-teams.mjs` / `scripts/test-fleet-templates.mjs` 对齐（7 → 8 支，新叙事底数）。
- **文档**：`docs/from-zero-to-first-team.md` 补「主理人团队」入口；`docs/facet-steward-team.md` 契约说明。
- **不做**：不新建 IM/对话后端（复用既有对话、通知与拍板队列）；不碰计费；不替人拍板；不改 tide 调度台账与七岗契约；不做模型训练/微调；不重写智能体市场/团队模板分发/实化器；不替代 Builder 建队队；不做跨用户团队目录或公开社交面；本期不接线真实运行时（模块为纯契约层，接线留后续 change）。

## Capabilities

### New Capabilities

- `facet-steward-team`: facet 主理人团队——用户自带的第一个智能体团队：官方 starter 种子（五岗、自带类目、生而全队暂停）、三层交互入口、发现并安装已有团队、团队信息读面、统筹工作计划、带证据的建议与系统任务、数字分身大脑（全景记忆 + 偏好 + 委托）。

### Modified Capabilities

（无——`official-starter-teams` 的序列新增类目以 `facet-steward-team` 的新增要求与守恒测试表达，不改旧 spec 文本）

## Impact

- **新增文件**：`docs/fleet-templates/facet-steward-team.seed.json`、`lib/steward-team-contract.js`、`lib/steward-team-discovery.js`、`lib/steward-work-plan.js`、`lib/steward-advice.js`、`lib/steward-twin.js`、`scripts/test-facet-steward-team.mjs`、`test/steward-team-contract.test.mjs`、`test/steward-team-discovery.test.mjs`、`test/steward-work-plan.test.mjs`、`test/steward-advice.test.mjs`、`test/steward-twin.test.mjs`、`docs/facet-steward-team.md`。
- **改动文件**：`web/src/lib/packGuides.ts`（STARTER_TEAMS 增 `steward` 类目条目 + role 联合类型）、`web/src/components/HelpDialog.tsx`（自带标签）、`scripts/test-official-starter-teams.mjs`（7 → 8 支）、`scripts/test-fleet-templates.mjs`（新种子叙事登记）、`docs/from-zero-to-first-team.md`。
- **复用不重造**：团队级 a2a 契约名沿用 `agent-team-serving`（`server/team-serving.js`）；派活/收结果沿用 `agent-fleet-orchestration`（`server/fleet-orchestration.js`）；业务档案沿用 `server/steward-profile.js`；委托状沿用 `lib/personal-mandate.js`；市场匹配沿用既有 `steward_market_search` 语义。
- **数据源**：`product-blueprints/facet-steward-team.yaml`（v1，7 故事 / 22 AC）。