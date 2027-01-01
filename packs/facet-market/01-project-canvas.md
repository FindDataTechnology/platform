# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 2 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `facet`（FACET · Multi-Harness × Multi-Agent 编排与长期协作）｜ 项目 `facet-market`（packId 沿用历史 id）｜ canonical domain `facet`
> 一级依据：`sources/research/facet.md`（2026-12-28 领域调研档案）｜ 核心证据：`facet-core` v39、`facet-capability-assembly` v10、`long-term-collaboration` v23、`goal-driven-self-iteration` v2、`harness-context-control` v3、`agent-rbac` v40、`agent-communication` v2、`facet-steward-team` v3、`team-builder` v4、`work-narrative` v1、`docs/facet-work-nodes.md`、`docs/fix-log.md` 等
> 目录/市场快照：`sources/domains.json#facet`（2026-12-26T21:35:20+00:00，仅作供给入口面证据）

## 一句话定位

**FACET 是 AI-native、Multi-Harness × Multi-Agent 的编排与长期协作平台**：把任意已安装的 harness（ACP 可接入的编码/对话 agent 等）与 agent 团队，统一编排到同一套**目标 / 工作 / 能力装配 / 权限 / 验证 / 记忆与叙事**机制上，让个人、团队与企业把跨天、跨月、跨 harness 的长期工作持续推进下去。

- **用户口径（2026-12-28）**：「做 FACET 的时候，你好像完全没有理解 FACET 的核心目的到底是什么。FACET 应该是 Multi-Harness、Multi-Agent 的编排。」
- **市场的位置**：`facet-market` 只是 FACET 的**供给/发现/安装入口面**（免登浏览 pack、按物种/分类筛选、`facet install`）——它很重要，但不是 FACET 的核心目的；v1 把市场当全部是定位错误。

## 为什么做（Problem）

1. **多 harness 割裂**：不同 harness 各有会话、模型、上下文与入口；用户被绑死在一家 harness 上，跨 harness 接手同一长期任务时要重复交代背景，长任务无法连续。
2. **多 agent 团队靠静态隔离拼装**：今天用「团队 = 静态隔离一组 skills + MCP」造智能体团队——上下文被与当前目标无关的能力占满；同一能力无法跨团队复用只能复制配置；装配决策不可追溯；验证结果只停留在打分，不能反哺能力清单/团队/验证体系。
3. **权限、交流、执行缺统一内核**：权限散在五处各判各的（换宿主就更宽松）；agent 间交流散落在多个产品线；执行事实分散在 Goal Loop、Tide change、Facet work、fleet 值守，人不知道持续工作到哪了、agent 开工拿不到同源上下文。
4. **长期协作断层**：长期标准散落在蓝图/OpenSpec/工作区约束/skills/rubrics，没有统一目录与生效版本；待拍板事项散落各处；跨月后判断、决策、证据、记忆丢失，长期协作退化成人工翻日志、模型自述和一次性提示词。

**如果没有它**：每条产品线各造一套编排、权限、消息与上下文；agent 团队是一次性提示词；多 harness 协作靠人肉搬运；长期工作无法持续。

## 给谁做（Roles）

| 角色 | 想要什么 |
|---|---|
| 个人用户 / 任务负责人 | 写一次目标就能持续迭代；在驾驶舱看懂进展、待拍板项；主理人团队帮发现/安装团队、排计划、给证据化建议 |
| Agent 团队 / 岗位 | 拿到与当前目标匹配的最小能力集与同源上下文，跨 harness 执行、留证据、可归因；按岗位声明记忆/通知/知库/RBAC |
| 企业管理员 / 权限负责人 | 权限可收窄、可撤销、可审计；按企业/角色配置信息密度、通知节奏、升级 SLA、语言与上下文预算 |
| 任何已安装的 harness | 经 ACP 接入 FACET #/chat 与工作卡；真实握手拿到模型/思考力度/上下文；接手长期任务时拿到目标、阶段、决策、标准版本、证据与记忆 |
| Pack 作者 / 供给方 | 把 skill/MCP/knowledge/tool 声明为可计算能力原子并上架；被装配器选中/延后/排除可解释 |
| 市场访客 / 安装者（子集） | 免登浏览在架 pack、按物种/分类筛选、订阅安装进壹座或命令行 harness（市场面职责，不是 FACET 全部） |

- **不适合**：把 FACET 当单家 harness 壳的人；要求 FACET 替代 Tide 调度/通用 IM/第二套权限或记忆系统的人；要求把团队静态隔离成 skills/MCP 清单的人。

## 做成什么样（Outcomes）

### 核心编排与长期协作判据（一级）

- **O1 · Multi-Harness ACP 可接入、可切换、上下文可控**：任意已安装 ACP harness 真实握手，agentInfo/configOptions/modes 来自握手；同一会话可实时切模型/思考力度不丢上下文；上下文用量可读、注入内容可见可控（`harness-context-control` v3）。
- **O2 · 按目标装配最小充分能力集**：pack 的 skill/MCP/knowledge/tool 声明为可计算能力原子；给定目标+岗位+权限+预算，装配器输出确定、可复现、带摘要的 `capability-set/1` 快照，逐条说明选中/延后/排除原因；工作卡携带快照并固化入账，证据/账本可归因到「哪套能力→什么结果」，验证结果反哺能力清单/资源/团队/验证体系（`facet-capability-assembly` v10）。
- **O3 · 跨 harness/agent 持续执行与自迭代**：Facet work 任务卡/租约/多节点执行 + Goal Loop 目标契约/缺口扫描/派生 work/独立验证/CI 裁决/暂停决策包；不替代 Tide change store 等权威执行系统，但能统一编排并消费它们的权威事实（`facet-core` v39、`goal-driven-self-iteration` v2、`docs/facet-work-nodes.md`）。
- **O4 · Agent RBAC 统一裁决可审计**：主体×动作×资源一处裁决；deny 优先、未知 action fail-closed、策略不缓存（撤销即时生效）；授权变更对下一请求生效并留痕；新授权层只叠加不放宽既有四层闸（`agent-rbac` v40）。
- **O5 · 长期协作有统一叙事与同源上下文包**：Goal Loop、Tide change、Facet work、fleet 值守自动投影为可追溯工作叙事（人看驾驶舱/智语话题）；同一来源生成可预算裁剪的 context pack（CLI/API/MCP）注入工作卡/harness；长期标准目录带 id/版本/哈希/生效版本；统一审批/拍板队列；企业/角色交互 profile 数据化（`long-term-collaboration` v23、`work-narrative` v1）。
- **O6 · 团队与建队有机制**：每位用户自带主理人团队（管家/秘书/智囊，帮发现安装、统筹计划、给证据化建议、做数字分身大脑）；Builder 建队即带知验台本体与验证方案；岗位可按需选择记忆/通知/知库/RBAC 权限；按实际使用数据定期、人批自迭代（`facet-steward-team` v3、`team-builder` v4）。
- **O7 · 供给面（市场）可持续供给**：pack 免登可浏览、按物种（pack/skill/mcp/facade/data-anchor/bench-asset/plugin/component/domain/capability）与分类线筛选、订阅安装落进壹座或命令行 harness；listing 规则 `public ∧ 非 unlisted ∧ curated`（`facet-market` v4）——**作为 O1–O6 的供给入口，不是领域全部**。

### 统一内核原则（贯穿 O1–O7）

- 权限走 agent RBAC 单一裁决点；agent 间交流走 `agent-communication` 单一账本（`agent_messages`，义务/期限/状态/去重可审计；Mattermost 退役）；长期话题/消息复用 gateway/zhiyu；叙事/上下文只读投影权威账本，不反向改权威执行系统；不新建第二套 IM/权限/记忆/调度。

## 边界（Out of scope）

- **不是「智能体市场」**：市场只是供给/发现/安装入口面；不得用市场浏览/筛选/订阅替代 FACET 编排与长期协作的核心叙述。
- **不是单家 harness 的壳**：不绑定豆包/Claude Code/Codex 等某一 harness；不修改 ACP 协议本体；不做跨 harness 统一模型重写/映射（模型值以各 harness 真实握手为准）。
- **不替代权威执行/调度系统**：不替代 Goal Loop、Tide change store、Facet work kernel、fleet 值守；FACET 提供统一编排控制面、能力装配、权限、叙事与上下文包，消费其权威事实。
- **不新建第二套权限 / IM / 话题 / 记忆账本**：不新建通用 IM/群聊平台（不找回已退役 Mattermost）；权限复用 `lib/rbac-decision.js`；长期话题复用 gateway/zhiyu；任务义务与拍板归 `agent_messages`；不把原始聊天记录整体灌入知识库/永忆。
- **不做按团队静态隔离 / 复制 skills 与 MCP**：能力由 FACET 按目标装配注入，要取代的就是静态隔离这条路。
- **不做付费与结算（本期）**：市场只做发现与安装入口；付费/计量另立。
- **不做可编辑/写操作叙事看板**：Work Narrative 只读权威台账 + 同步/已读/摘要/导出；不调用模型生成无证据状态/指标/摘要（里程碑/周报用确定性模板 + 事件证据引用）。
- **不做自动部署或不可逆操作**：`autonomy.allowIrreversible/allowDeploy` 为 true 直接拒绝；模型训练/微调流水线不做（数字分身只做可测的全景记忆+偏好+委托基础）。

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `facet` · 谦面 Facet（`facet`） |
| 领域本质 | AI-native、Multi-Harness × Multi-Agent 编排与长期协作平台（市场是供给面） |
| 核心蓝图群（版本） | `facet-core` v39（2026-12-25）；`facet-capability-assembly` v10（2026-12-28）；`long-term-collaboration` v23（2026-12-27）；`goal-driven-self-iteration` v2（2026-12-26）；`harness-context-control` v3（2026-12-25）；`agent-rbac` v40（2026-12-27）；`agent-communication` v2（2026-12-25）；`facet-steward-team` v3（2026-12-24）；`team-builder` v4（2026-12-26）；`work-narrative` v1（2026-12-26）；`facet-market` v4（2026-12-16） |
| 关键机制 | capability-set/1 能力装配；ACP 真实握手；Facet work `run-card/1` 多节点；Goal Loop `goal-loop/1`；Work Narrative + context pack；agent RBAC 统一裁决；agent_messages 单一账本 |
| 运行证据（文档） | `docs/facet-work-nodes.md`（2026-12-25 核实）：共享 PG 5432 `facet_work` / schema `fleet`，三台 WinServer 节点，`facet` 0.5.6；`docs/fix-log.md` 记录 2026-12-24~28 facet #/chat 多 harness ACP、规则发布+RBAC、facet work 多节点、goal loop 等 |
| 市场面快照（子集） | `domains.json#facet`：167 个公开 pack 匿名可浏览（2026-12-26 实测）；faces 2（web, gateway_mcp）；solves 3（stale 0） |
| 目录/市场快照 sha | `4bcb0e709963…`（2026-12-26T21:35:20+00:00）；`facet-market.yaml` v4 sha `2a5194a5bc3c…` |

**关键假设**：本素材包冻结调研档案与蓝图/文档证据，用于人机同读的规划与验收依据；线上实时状态、harness 实际握手、节点在线数以源服务与实跑回执为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本 + `sources/research/facet.md`；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`；大改先更新 `sources/research/facet.md`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/facet-market/06-golden-samples/verify-golden.py
node render-views.mjs packs/facet-market
node build-review.mjs packs/facet-market
node check-pack.mjs packs/facet-market
```

来源：`sources/research/facet.md`（一级）· `sources/product-blueprints/*`（核心蓝图群）· `docs/facet-work-nodes.md`、`docs/fix-log.md` · 快照 `sources/domains.json#facet` / `sources/product-blueprints/facet-market.yaml` v4 · sha256 见 `06-golden-samples/source-index.json`。