# Design: facet-steward-team

## 背景（2026-12-19 基线实测）

| 既有物 | 现状 | 与「主理人团队」的缺口 |
|---|---|---|
| `web/src/lib/packGuides.ts` `STARTER_TEAMS` | 7 支官方 starter（1 首选 + 2 次选 + 3 进阶 + 1 造队），role 联合类型 `preferred｜secondary｜advanced｜builder`；`scripts/test-official-starter-teams.mjs` 钉 `length === 7` | 没有「用户自带 / 管家」这一类目，也没有主理人团队条目 |
| `docs/fleet-templates/*.seed.json` | 9 枚官方种子；`scripts/test-fleet-templates.mjs` 守恒（`parseFleetTemplate`、`agents[] ↔ pack-preset/auditor 1:1`、`SEED_ORCHESTRATION_NARRATIVE` 叙事底数、cadence 必含 `{{fleetContext}}`） | 没有主理人团队种子；新种子必须登记叙事底数 |
| `team-steward`（`docs/team-steward.seed.json`、`server/steward-profile.js`、`server/steward-mcp.js`、`server/team-steward-sweep.js`） | 单人格常驻主理人：只提案不写、两轴提案；工具面 `steward_profile_read / steward_remember / steward_market_search` | 是单人格不是团队；不自带；没有「发现并安装」「统筹工作计划」「三层交互」的团队级承接 |
| `personal-staff-fleet`（内部种） | 个人幕僚团五岗（幕僚长 / 评审官 / 侦查官 / 书记 / 审计官），内部种子·非公开 | 非公开、非 starter；服务对象是内部幕僚场景，不是全体用户的第一个团队 |
| `agent-team-serving`（`server/team-serving.js` / `team-serving-policy.js` / `team-serving-quota.js`） | 团队级 a2a 端点契约 | 契约在，但「谁是用户对外统一入口」没有定义 |
| `agent-fleet-orchestration`（`server/fleet-orchestration.js`） | 编导边：dispatch / handoff / report / fanout / trigger / event | — |
| `agent-personal-mandate`（`lib/personal-mandate.js`） | 委托状：域 × 决策模式 × 动作范围 × 知情范围 | 没有团队级承接者来执行「未配置域 = advise」 |

## 决策

### D1 — 主理人团队用「官方 starter 种子 + 新增 steward 类目」交付

- 种子：`docs/fleet-templates/facet-steward-team.seed.json`，名字「主理人团队」，版本 1.0.0。
- 五岗（all self-carried `pack-preset`，`{{PACK_ID}}` 占位符；全被动岗，无 cadence）：

  | ref | title | 一句话职责 |
  |---|---|---|
  | `steward` | 主理人 | 统一入口：对主用户澄清 / 拍板 / 汇报 / 升级，对其他团队接活 / 派活 / 收结果 |
  | `scout` | 寻队官 | 发现并推荐系统已有的智能体团队；读各团队真实信息作答 |
  | `planner` | 计划官 | 把目标拆成可查计划（任务 / 负责团队或岗位 / 时间 / 依赖），盯偏离 |
  | `strategist` | 军师 | 秘书团 / 智囊团：带证据的建议 + 告知系统任务与待拍板项 |
  | `scribe` | 书记 | 数字分身大脑：全景记忆 + 偏好 + 委托基础，未采集如实标 |

- 编排边：`dispatch` × 4（steward → 四岗）+ `report` × 4（四岗 → steward）。叙事登记 `SEED_ORCHESTRATION_NARRATIVE["facet-steward-team.seed.json"] = { dispatch: 4, report: 4 }`。
- 序列：`STARTER_TEAMS` 的 `role` 联合类型加 `"steward"`（呈现标签「自带」），条目排在最前（用户自带 → 首选 → 造队 → …）。消费方 `HelpDialog.tsx` 的联合类型与标签对齐；`scripts/test-official-starter-teams.mjs` 从 7 支改钉 8 支（preferred 1 / secondary 2 / advanced 3 / builder 1 / steward 1）。
- 不自动安装、不自动启动（沿既有 starter 语义）；实化后全队暂停（无 cadence 岗天然不自动触发）。

### D2 — 契约层是纯函数模块，不接数据库、不写台账

本期新增 5 个纯函数模块（`lib/steward-team-*.js` 等）承载可判验收的契约；真实运行时接线（把模块塞进 server 路由 / MCP）留后续 change。理由：蓝图 22 条 acceptance 是契约级判据；先把「可判红的纯函数契约 + 种子 + 序列」立起来，避免在 server 大文件里开大手术。

| 模块 | 担保的蓝图故事 | 关键导出（语义） |
|---|---|---|
| `lib/steward-team-contract.js` | S6 三层交互 | `classifyInbound`（team / owner / coordination 三层）、`buildDecisionItem`（2–6 个结构化选项 + 必带证据，缺一拒绝）、`guardOwnerDecision`（未拍板不代拍） |
| `lib/steward-team-discovery.js` | S2 发现安装、S3 团队信息 | `recommendTeams`（候选带名称 / 定位 / 岗位 / 凭据 / 来源；无匹配 `{ matched: false }` 并给 builderEntry）、`guardInstall`（未确认零安装）、`formatTeamFacts`（带 `as_of` 陈旧标注；读失败如实说） |
| `lib/steward-work-plan.js` | S4 工作计划 | `buildPlan`（任务 / 负责团队或岗位 / 时间 / 依赖）、`listMissingDependencies`（逐条点名）、`deviationOptions`（偏离时 2–6 个结构化选项） |
| `lib/steward-advice.js` | S5 建议与系统任务 | `listSystemTasks`（真实台账读数，带 id 与出处）、`buildAdvice`（证据必带，不足返回「证据不足以建议」）、`toDecisionProposal`（改动只入拍板队列） |
| `lib/steward-twin.js` | S7 数字分身大脑 | `recallProfile`（召回引用 / 未采集标注）、`decideByMandate`（未配置域 = advise；act-notify 执行并通报；越权拒并记审计） |

### D3 — 复用既有契约名，不造第二套

- 团队级 a2a 端点沿用 `agent-team-serving` 的既有契约名；派活沿用 `agent-fleet-orchestration` 的 dispatch 边；业务档案字段沿用 `server/steward-profile.js` 的 goals / constraints / pains / assets / note 五段；委托状决策模式沿用 `lib/personal-mandate.js`（advise / act-notify / …）；市场匹配沿用 `steward_market_search` 语义。
- 不新建 IM / 对话后端、不碰计费、不改 tide 台账与七岗契约、不做模型训练 / 微调。

### D4 — 与 team-steward / personal-staff-fleet / Builder 的边界

- `team-steward`：保持其「常驻单人格、只提案不写」的既有定位不动；主理人团队是**团队**、自带、管三层交互——两者并存，主理人团队可复用其 `steward_*` 工具面语义。
- `personal-staff-fleet`：保持内部种子身份，不冒名；主理人团队是公开的官方 starter。
- Builder 建队队：造队归它；主理人团队只负责发现、推荐、经确认后安装。

## 风险与回滚

- 改 `STARTER_TEAMS` 计数会让 `scripts/test-official-starter-teams.mjs` 红——同卡内一并更新（1.1）。
- 新种子的叙事底数若漏登记，`scripts/test-fleet-templates.mjs` 会红并点名——1.1 验收命令覆盖。
- 全部为新增文件 + 小改 2 个前端常量文件与 2 个测试；无数据迁移、无 schema 变更、可整卡回滚。