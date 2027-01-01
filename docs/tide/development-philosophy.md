# Tide 开发哲学与多模式选择手册（canonical）

> 状态：v1.4（2027-01-01）。本文回答：经典开发方法在 AI 长期迭代中如何拆解为可插拔的**开发哲学（Mode）**、并行运行实例（Workstream）、通用执行体（Run/Packet）与阶段方法、门禁、角色、文档对象、能力装配；Sprint 只是部分 Mode（batch 策略）的可选批次形态，不再要求所有项目只遵循一种开发模式，也不要求同一时间只能有一个 mode。

## 一、核心判断：开发模式是“组合”，不是“唯一流派”

经典方法论（瀑布、Scrum、XP、BDD、DDD、TDD、Spec-Driven、Discovery、DevOps、审批治理）并不是互斥的。它们各自擅长回答不同问题：

| 经典方法 | 真正擅长回答的问题 | 在 Tide 中可落的位置 |
| --- | --- | --- |
| Discovery / 调研取证 | 值得做什么、事实与假设是什么 | 独立 `discovery` 模式；或 `hybrid` 的 `discover` 阶段 |
| 瀑布 / 阶段门禁 / 审批 | 什么条件下才允许进入下一步 | `method.stages` + `method.gates`（auto/manual/judge）+ 蓝图到执行审批 |
| DDD | 领域边界、语言、上下文与能力如何建模 | `ddd` 模式或 `hybrid` 的 `model` 阶段；`doc-ddd-domain-model` 对象模板 |
| Spec-Driven | 用什么可评审契约约束实现 | `spec-driven` 模式或 `hybrid` 的 `specify` 阶段；`doc-spec-driven-spec` |
| BDD | 行为如何用外部可观察场景表达 | `bdd` 模式或 `hybrid` 的 `specify` 阶段；`doc-bdd-scenarios` |
| TDD | 如何用红→绿→重构保证实现正确 | `tdd` 模式或各模式 `implement` 阶段方法/practices |
| Scrum / Sprint | 一批工作如何分组、控制在制、持续交付增量 | batch 策略下的 Sprint Run（`fast-sprint` 默认 Scrum 四阶段）：规划、18 槽并发、串行集成、看板、复盘指标；非 batch Mode 不需要 Sprint |
| XP / 工程实践 | 小步提交、持续集成、自动化验证、重构 | Run/Packet 的独立 worktree、串行集成、`verify-command`、文档/门禁校验 |
| DevOps | 如何稳定交付到运行态并观测 | `land`/`verify` 阶段、批次 CI 留证、显式 release 审批落地 main、门禁与健康验收 |
| 审批 / 治理（Autoforgated 思路） | 谁在什么证据下批准关键决策 | required manual/judge gate + `gateApprovals`/`gateApprovalLog`；阶段覆盖审计 |

Tide 的设计哲学因此是：**共享一个执行内核（Run/Packet + 全局 18 槽 + 串行落地锁 + 记忆/能力/文档对象），把方法论做成可版本化、可继承、可实验、可治理的插件与阶段策略**。Mode 决定“工作怎么组织、有没有批次、用什么阶段与门禁、交付哪些文档对象、绑定哪些记忆/A2A/能力”；Workstream 把某个 Mode 的快照绑定到仓库范围并长期或按需运行，多个 Workstream 可并行。Sprint 只是 `fast-sprint` 等 batch 策略 Mode 给一批 Run 起的名字，不是所有 Mode 的共同前提。

## 二、并行执行模型：Mode / Workstream / Run / Packet

| 概念 | 角色 | 关键约束 |
| --- | --- | --- |
| **Mode** | 开发哲学与流程插件：阶段/循环、门禁、文档对象、角色、能力、记忆/A2A 绑定、编排策略 | 决定“有没有 Sprint/批次”；可版本化、继承、实验、市场分发；快照固定在 Workstream 上，运行中不漂移 |
| **Workstream** | 某个 Mode 的长期/按需运行实例 | 固定 `modeSnapshot` + repo + scope；可暂停/恢复/删除；多个 Workstream 并行 |
| **Run** | Workstream 产生的执行体 | 只有 batch 策略的 Run 才称 Sprint；`runKind` 记录 `sprint/item/stream/round` |
| **Packet** | Run 内的执行单元（原 Sprint packet） | 独立 worktree/ACP 会话/阶段门禁/文档证据；共享全局 18 槽，串行落地 |
| **共享内核** | 工作项池、claim/lease、全局 18 槽、落地锁、记忆/能力、文档对象、看板/API | 不按 Workstream 各开 18 槽；同一仓库同时只允许一个 main 落地临界区 |

运行约定：
- 全局并发上限仍是 **18**（`TIDE_SLOT_TARGET`/`TIDE_SPRINT_CAPACITY`，槽位租约 `<dispatch>/slots/slot-01..18.lease`，进程死亡自动回收）；
- 落地用 `<dispatch>/locks/land-<hash>.lock` 按 repo+remote+branch 串行；任务包只做实现与定向局部验证，批次统一 `integrate → ci（精确绑定集成 SHA）→ release 显式审批落地`，worktree 租约与孤儿清扫由运行时硬约束维护；
- 没有 Workstream 时，旧单 Sprint 泵与 `facet sprint` 行为完全保留（`active dev-mode` 仅作为旧路径默认回退）；
- 存在 Workstream 时，supervisor 按 `workstreams/*.json` 并行调度：为每个 Workstream 启动/复用 `facet sprint loop --workstream-id <id>` runner，`per-item` 会自动补足到 `maxSlots` 个单项 Run。

## 三、可组合原语（六类）

1. **模式（Mode，`modes/<id>/mode.json`，`tide-development-mode/1`）** ——完整的开发哲学/流程契约与流程插件
   - 编排：`orchestration`（可选，v1 兼容默认）：`strategy: batch|per-item|scope-stream|exploration-round`、`label`、`workUnit`、`timebox: sprint|none`、`maxItems`；`per-item` 强制单次 1 项。内置 `fast-sprint`=batch/Sprint/timebox=sprint，`tdd`/`bdd`=per-item（TDD 循环/行为切片，timebox=none），`ddd`=scope-stream（领域工作流），`discovery`=exploration-round（探索轮）；
   - 规划：`planning.sources/selection/groupBy/capacity/limit`；
   - 执行与治理：`execution.harness/autoIntegrate/autoLand`（只允许 false）`/landRemote/timeoutMs` + `governance.template` 与可调 `governance.params` + `default: true` 默认模式标记；
   - 方法：`method.stages[]`、`method.gates[]`、`method.roles[]`、`method.stageExecution: single|serial`；
   - 文档：`documents[]`（`format: object|file`、模板 pin `{id,version,digest}`、输出路径、`stage`、`when` 条件）；
   - 绑定：`bindings.memory`（fd-memory 域/键）、`bindings.a2a`（生命周期通知与角色/负责人路由）、`bindings.abilities`（Facet pack/skill 能力装配）；
   - 继承：`extends` + `facet mode init <id> --from <base>`，材料/文档/阶段/门禁/角色按 id 合并，绑定递归合并，快照记录 `lineage` 与 `digest`。
2. **工作流（Workstream，`tide-workstream/1`，`<dispatch>/workstreams/<id>.json`）** ——某个 Mode 的运行实例，固定 `modeSnapshot`（含 orchestration）、仓库与作用域（`scope: {blueprint, domain, includeChanges}`）、并发上限 `maxSlots`，并可配置 `priority`（-100..100，调度公平）、`tags`（最多 8 个）、`recoveryPolicy`（自动恢复开关/次数/退避/熔断阈值）、`owner/team`（写操作归属保护；非 owner/同组/管理员拒绝，配额由 `FACET_WORKSTREAM_QUOTA`/`FACET_WORKSTREAM_USER_QUOTA` 控制）。`per-item` 最多并行 `maxSlots` 个单项 Run，其余策略同时一个 Run。多个 Workstream 可并行运行、互不覆盖 mode，同仓库不同蓝图/领域可分别用不同 mode；可变字段经 `edit` 审计修改，`mode/repo/strategy` 不可变（变更走 `clone`），支持 `archive`、带活跃 Run 保护的 `remove`、`cancel` 未落地 Run、`auto-recover`（连续失败达到阈值自动 pause 熔断）。摘要、CLI、API、Run 详情时间线与 `/sprint` 卡片同时暴露 `activeRuns`/`recentRuns` 的每包阶段进度/阻塞门禁、`activeRunCount/finishedRunCount/runStatusCounts`、`health`、`metrics`（成功率、恢复/取消计数、`blockedGates`、`usage` token/成本/回合/时长聚合），既可看当前在做哪一阶段，也可回看最近结束 Run 的结果与阶段进度；失败/受阻/待关注包可在看板或 `facet workstream recover|retry` 重新排队（保留阶段/文档/门禁证据、写恢复审计、运行中 fail-closed；集成失败对齐 runner 规则切 fresh `-rN` 分支、串行阶段未完成原地续跑），由 supervisor 自动续跑。
3. **运行体（Run）与执行单元（Packet/Job）** ——Workstream 领取工作项后生成 Run（沿用 `facet-sprint/1` 存储，附 `workstreamId/runKind/modeLabel/orchestration/globalSlotPool`）；`runKind` 由策略映射：`batch→sprint`、`per-item→item`、`scope-stream→stream`、`exploration-round→round`。Run 内含 Packet（独立 worktree + ACP 会话 + 阶段/门禁/文档/证据），并行执行但共享全局 18 槽与仓库级 main 落地锁；工作项用 `<dispatch>/claims/<sha1(repo+candidateId)>.json` 原子领取，避免多个 Workstream 规划同一 story/change。
4. **阶段方法（Stage Method）**：阶段可声明 `method`、`practices`、`role`、`exitCriteria`；同一模式可以在发现阶段用 Discovery、建模阶段用 DDD、规格阶段用 BDD、实现阶段用 TDD、交付阶段用 DevOps。`serial` 模式按阶段断点执行，每阶段独立提示词/提交/门禁并维护 `stageIndex` 与 `stageResults`；内置 `tdd`、`bdd`、`ddd`、`discovery`、`spec-driven`、`hybrid` 已启用 `stageExecution: "serial"`，TDD 的 `red→green→refactor→verify→land` 是真正串行循环而不是一次纵切。
5. **门禁与审批（Gate）**：`auto`（`result-done`/`documents-required`/`documents-stage`/`verify-command`/`integration-verify`/shell `command`）、`manual`、`judge`（外部命令或本地 ACP harness，严格 JSON 裁决，fail-closed）；所有审批写入 `gateApprovals/gateApprovalLog/gateJudgeRuns`，已集成包冻结。
6. **对象化文档与知识外挂（Object Template + Memory）**：文档是 `object-template` 管理的 Git 可版本化对象，模式固定模板版本与摘要，运行期初始 draft、完成时校验 pin/blocks/refs/review；模板演进通过 `object-template upgrade/migrate`（schema diff、dry-run 计划、`--fill` 补全新必填字段、批量 `--write` 原地升级）迁移已有实例并保留历史，不手改模板 pin；长期记忆走 fd-memory，能力装配走 `bindings.abilities`，Agent 间通知走 A2A + outbox。AI 是概率生成器且上下文有限，所以用外部对象、模板、快照与门禁承载长期结构和可追溯证据，而不是依赖会话记忆。

## 四、内置八模式选择矩阵

| 模式 | 适用场景 | 默认阶段（method） | 关键交付文档 |
| --- | --- | --- | --- |
| `fast-sprint` | 批量实时缺口、快速迭代、已有明确验收 | Scrum：plan → implement → verify → land | `doc-change-summary`、`doc-architecture-spec` |
| `bdd` | 行为口径需与业务/客户对齐，外部可观察场景优先 | serial：specify（行为规格）→ implement → verify → land | `doc-bdd-scenarios`、`doc-change-summary` |
| `spec-driven` | 契约/接口/规格复杂，需先固化可评审规格 | serial：specify（规格）→ design → implement → verify → land | `doc-spec-driven-spec`、`doc-change-summary` |
| `ddd` | 领域边界、聚合、上下文语言复杂 | serial：discover → model（领域建模）→ implement → verify → land | `doc-ddd-domain-model`、`doc-change-summary` |
| `discovery` | 方向未定、需先取证与形成决策 | serial：frame → research → synthesize（探索简报）→ decide（决策摘要） | `doc-discovery-brief`、`doc-change-summary` |
| `tdd` | 逻辑复杂、回归风险高、需要测试先行 | serial：red（测试计划）→ green → refactor → verify → land | `doc-tdd-test-plan`、`doc-change-summary` |
| `hybrid` | 全链路复杂项目，需在一批内组合多种方法 | serial：Discovery → DDD → BDD → TDD → 持续验证 → DevOps，含 `method-review` 自动 judge | `doc-discovery-brief`、`doc-ddd-domain-model`、`doc-bdd-scenarios`、`doc-tdd-test-plan`、`doc-change-summary` |
| `solution-design` | 领域能力方案评审、架构/能力蓝图迭代 | 方案分析 → 方案产出 → 评审 | `doc-capability-solution`（按领域输出对象实例） |


> 阶段文档门禁按阶段收口：BDD 在 specify 由 `specify-docs` 卡行为规格，DDD 在 model 由 `model-docs` 卡领域模型、在 land 由 `delivery-docs` 卡变更摘要，Discovery 在 synthesize/decide 由 `discovery-docs`/`decision-docs` 分别卡探索简报与决策摘要，Spec-Driven 在 specify/land 由 `spec-docs`/`delivery-docs` 卡规格与变更摘要，TDD 在 red 由 `red-docs` 卡必选测试计划、在 land 由 `delivery-docs` 卡变更摘要；被阻断的阶段保留 worktree/session 与阶段结果，审批/补齐后下一轮从断点继续，不需要重跑已完成阶段。
>
> 质量门禁：所有会改代码的内置模式（`fast-sprint`/`bdd`/`ddd`/`spec-driven`/`tdd`/`hybrid`/`solution-design`）都声明 `verify-command`（配置了验证命令必须通过，未配置时 skipped）；`bdd.scenario-review`、`ddd.domain-review`、`discovery.evidence-review`、`spec-driven.spec-review`、`solution-design.solution-review`、`hybrid.method-review` 均为 required judge 门禁，默认 `doubao` harness + `auto:true` 自动评审，评审结论写入 `gateJudgeRuns`；也可用 `facet sprint judge` 手动重评或看板/`sprint approve` 人工覆盖。
>
> 模式契约可检查：`facet mode explain <id> --strict` 把模式展开为逐阶段契约（阶段素材/文档/门禁/角色）并执行 readiness 检查（阶段素材覆盖、必选文档↔文档门禁、judge 配置与 auto、verify-command、模板 pin、能力装配），`facet mode compare --strict` 输出 8 模式对照矩阵（含 `stageDocuments`/`documentsByStage` 阶段文档矩阵）；`/api/tide/modes` 与 `/sprint` 模式卡片展示就绪徽标与阶段契约。`facet mode stats` 聚合自动评审 gateJudgeRuns 的通过/驳回/异常与高频驳回门禁，并进入推荐理由。
>
> 阶段级方法素材：8 个内置模式均自带辅助材料，其中 `tdd`/`bdd`/`ddd`/`discovery`/`spec-driven`/`hybrid`/`solution-design` 的手册按 `stages` 绑定到具体阶段（例如 TDD 红-绿-重构手册只在 red/green/refactor 注入、验证与交付手册只在 verify/land 注入；BDD 场景编写只在 specify 注入；DDD 建模只在 discover/model 注入；Discovery 决策手册只在 decide 注入；Hybrid 分前半段方法链与后半段 TDD 交付注入）；构建 prompt 时只拼接当前阶段匹配的素材，且素材快照计入模式 digest 并展示在看板/API。

## 五、选择决策树（给 AI 与客户）

1. 目标是否清晰、验收是否已明确？否 → `discovery`。
2. 主要难点是领域边界/术语/上下文？是 → `ddd` 或 `hybrid`（model 阶段）。
3. 主要难点是行为口径与验收场景？是 → `bdd`。
4. 主要难点是接口契约/规范一致性？是 → `spec-driven`。
5. 主要难点是回归风险与实现正确性？是 → `tdd`。
6. 是批量、多 story、持续交付且方法已成熟？是 → `fast-sprint`。
7. 跨多个阶段且不确定哪种方法更优？→ `hybrid`，或先跑跨 Sprint 模式对照实验。
8. 目标是产出/评审领域能力解决方案？→ `solution-design`。
9. 同一仓库是否要同时跑多个不同 mode/领域？→ 创建多个 Workstream（各自固定 mode 快照与 blueprint/domain 范围），无需切换全局 active。

命令行选择面：
- `facet mode recommend --goal "..." --repo .`（可加 `--strategy balanced|reliability|speed`，结合历史契约/阶段/A2A 证据）；
- `facet mode use <id|auto>`：`auto` 让泵在实验或推荐结果中选择；
- `facet sprint plan --mode auto|recommend --goal "..."`；
- `facet mode validate [--strict-abilities]` 检查 manifest、模板 pin、能力缺失；
- `facet workstream create --id <id> --mode <mode> --repo <dir> [--blueprint <id>|--domain <name>] [--max-items N] [--max-slots N] [--priority N] [--tags a,b] [--owner <id>] [--team <team>]`：创建并行工作流；`facet workstream list|show|edit|clone|archive|tick|pause|resume|remove|recover|retry|cancel|auto-recover|run` 管理生命周期、取消与 Run 详情（`recover|retry` 支持 `--run`/`--packets`/`--note`/`--dry-run`，`remove` 活跃 Run 需 `--force`）；`/sprint` 看板提供 Workstream 面板、编辑/克隆/归档/自动恢复/取消与时间线详情。

## 六、模式实验、覆盖与治理闭环

- **跨 Sprint 对照实验**：`facet mode experiment start <id> --modes bdd:1,tdd:1 --min-samples 3 --fallback-mode fast-sprint [--activate]`；按 sprintId 确定性分流，统计按实验隔离；达到样本后输出 `verdict`（`collecting` / `prefer` / `inconclusive` / `guardrail_breached` / `fallback`）。
- **结果化与报告**：`experiment stop [<id>]` 保存 `result`；`experiment status` 透出 `verdict/result/recentAssignments`；`experiment report [<id>] [--out file]` 输出 `tide-mode-experiment-report/1`（变体指标、样本、scopedSprints、分配记录）。`/sprint` 看板展示当前/最近实验、样本进度、护栏与回退原因。
- **显式应用**：只有 `experiment stop --auto-apply` 或 `experiment apply [<id>]` 才会把裁决写回 active `dev-mode`；无裁决 fail-closed（`MODE_EXPERIMENT_NO_DECISION`），不会静默切模式。
- **阶段级覆盖**：`facet sprint stage-override` 或看板表单可对未集成包覆盖单阶段 method/role/practices/exitCriteria 及 `addDocuments`/`replaceDocuments`（固定 template pin，生效文档驱动提示词与门禁），写 `stageOverrides/stageOverrideLog`；不修改模式快照、不绕过门禁，已集成/落地冻结。运行态产出台账见 `/sprint`、`#/objects` 与 `GET /api/tide/document-ledger`（按 mode/Workstream/Run/template 聚合 pin、自动起草、verify 回执、模板漂移与字段级 `object.issues`/`remediation.fields` 诊断；停滞包 pending 文档以 `recover_packet` 从文档待处理分流、保留在 `pendingStalled`/`remediationCounts` 可见；对象库 API `runtimeDocuments`（含 `byWorkstream`）与模式 `runtime` 同源，`#/objects` 可按模式/模板/待处理文档下钻到 `/sprint` 已过滤台账）。
- **能力装配校验**：内置模式均声明 `method.bindings.abilities`；`facet mode validate` 返回解析后的可用/缺失能力与 `abilityWarnings`，`--strict-abilities` 将缺失升级为校验失败，避免模式引用不存在的 pack/skill。
- **市场分发**：`facet mode market publish/list/install/check/update` 支持 sha256、Ed25519 签名、semver、模式继承与对象模板依赖解析；bundle 内嵌引用对象模板并在 install/update 一键发布/校验，失败回滚；内部模式与客户自定义模式走同一插件契约。
- **模板升级与文档迁移**：`facet mode upgrade-documents` 按 registry `replacedBy`（或 `--to`）升级模式文档 pin（默认 dry-run，`--write` 校验后落盘）；`facet sprint document-migrate`（或 `POST /api/tide/sprint/document-migrate`）在未结束包内升级对象实例、重固定 `packet.documents`/`stageOverrides` pin、刷新 `documentResults` 并写 `packet.documentMigrations` 审计；不改 `modeSnapshot` 与已落地记录，失败不产生部分写入；`facet sprint close-packet` 显式关闭历史停滞包为 `canceled`（未解决文档标 `not_applicable` 并保留 `closedFromStatus` 审计），`facet sprint waive-document` 仅豁免 `required=false` 条件文档为 `not_applicable` 并写豁免审计，均默认 dry-run、不伪造回执。

## 可验证性原则（强制，先于实现）：先定判据，测试即证据，CI 回写迭代

**可验证性是 Tide 开发流程与 FACET 实现流程的第一原则。** 不是“先写实现、事后补测试”，而是写测试代码的同时就产出可被 Tide verify 消费的证据：每条用户故事/验收场景先有可观察判据，再让测试与实现对齐，CI 固定运行并留存截图/录屏/日志，迭代记录写回蓝图与客户证据看板。Tide change 的 implement / verify 节点、FACET 实现会话、fast-sprint 工作包与 fix 车道都必须遵守；没有绑定证据的改动不得宣称完成。

0. **先判据后实现，真实运行优先**：动代码前先写清可观察验收（Given/When/Then、可复跑命令或可展示界面）。跨进程/服务/存储/协议边界（描述符组合、服务启动、协议适配、数据落盘）必须至少有一条真跑路径（真进程/真盘/真 IO/loopback HTTP），mock 单测只能补充；`evidenceMode: mock|mixed` 必须写清 note，不得冒充 real。
1. **测试不是孤立代码，必须声明蓝图归属**：新增或修改测试时，同步在 `verification/verification.yaml` 中增加/更新 binding，写清 `blueprint`、`story`、`scenario`、`tests`。没有绑定或绑定指向不存在的故事/场景/文件时，`validate` 与 CI 直接失败。**写入改动前跑 `node scripts/check-verifiability.mjs --base origin/main --head HEAD`**：UI 面改动必须有同批改动的 `visual: true` Playwright binding，非 UI 源码改动必须有同批改动的已绑定测试，改动测试必须被某个 binding 引用；临时豁免只能进 `verification/verifiability-waivers.json`（files/reason/owner/未来 expires）。
2. **验收必须可展示，测试必须留证据**：CI 是固定留证环节——`gates` 的 `run-node` 保留 TAP 日志，`e2e` 的映射 Playwright 用例在证据模式下自动保存截图与录屏，`verification-evidence` job 聚合为迭代记录与客户证据包 artifact。不允许只凭口头说明或本地日志宣称场景通过。
3. **视觉场景必须同时有截图和录屏**：`visual: true` 的绑定缺任意一项即判失败；客户证据页看不到证据就不能算通过。`evidenceMode: mock|mixed` 必须写明 note，不冒充真实验证。
4. **测试结果与蓝图场景固定对应、状态自动回写**：Tide 侧用 `scripts/tide-verification.mjs ingest --repo <owner/name> --run-id <id> --commit <sha>` 把 CI artifact 拉回 workspace，生成 `verification/iterations/<id>/`（不可变、附件 sha256 固化）、更新 `verification/iterations/index.json` 与蓝图 `*.evidence.json` sidecar，并同步到看板客户证据页。
5. **失败必须撤证，防假绿**：失败、缺失或 visual 缺截图/录屏的绑定会在 sync 时移除对应旧 sidecar 证据（保留其他手工证据），`verify` 重检附件哈希、bundle provenance 与 `criteriaHash`；重跑通过后才能恢复绿色。
6. **蓝图变更驱动证据失效与重验**：sidecar 证据绑定 `criteriaHash = scenarioHash(story, scenario)`。蓝图故事/场景文本变化后旧证据自动失效，修改蓝图必须同步更新绑定与测试并重跑 CI。
7. **迭代留痕，不做一次性验证**：每次 CI run 生成独立 iteration 记录并索引，历史可追溯；看板 `#/tide?view=evidence` 直接显示最新迭代的场景通过状态、截图和录屏。没有进入迭代记录与看板的验证，不算完成本次迭代。
8. **老测试逐步补挂**：仓内已有测试优先以文件级 selector 挂到对应故事场景（必要时加 `titleContains/titleIncludes`），视觉场景补 Playwright 用例并标 `visual:true`，持续消除“有测试但蓝图无验证证据”的空白。

细节、命令与 CI 固定环节见 `docs/tide/verification-evidence.md`。

## 能力组装范式（范式级，强制，2027-01-01）：Ability 是可复用能力包，Pack 只引用不复制

**Ability 不是“只有后端 API 的契约”，而是平台级、可版本化、可装配的能力包；pack 通过语义引用把能力组装成产品，不复制实现。** 这是与可验证性同等重要的软件设计原则，适用于 Tide 软件设计、FACET/Ability 层、领域范式、pack、dashboard 与智能体构建应用的全过程；裁决见 `docs/adr/0038-ability-delivers-contract-toolkit-components-dashboard-kit.md`，领域迁移清单见 `docs/domain-patterns/ability-composition-requirement.md`。

1. **平台级归属，pack 只是消费方**：会议、Chat、录音转写与纪要、通知等横向能力是平台级 Ability，可被多个 pack 同时引用；依赖方向固定为 `pack → ability`，Ability 不得依赖具体 pack、pack 路由或 pack 私有状态，任何产品线不得再私有复制一套。
2. **四类交付面，按需声明**：每个 Ability 必须有 `contract`（API/数据模型/权限/租户边界/验证）；可选提供 `toolkit`（给智能体调用的工具：schema、权限、示例、评测）、`components`（宿主可嵌入 UI：headless hooks、原子组件、复合组件）与 `dashboards`（widget + `workbench-spec/1` 模板）。不是每个 Ability 四样都要有，但声明了 UI 消费面就必须有组件契约、宿主注入协议与运行证据。
3. **pack 语义引用 + 宿主注入**：pack manifest / dashboard 只按 `abilityId` + 版本范围引用（如 `meeting: "^1.2"`、`chat: "^1.0"`）；宿主统一注入主题、i18n、鉴权、租户、当前用户、路由与降级策略。组件不直接读 pack 私有状态、不硬编码全局路由，权限与租户隔离在服务端 Contract 执行（隐藏按钮不算鉴权）。
4. **分层复用，不做巨型 UI 单体**：Ability 提供原子组件、复合组件（如 `ChatPanel` / `ChatDock` / `Thread`、`RecordingButton` / `MinutesEditor`）与可组合 dashboard 模板；pack 负责页面编排、品牌与业务组合，可组合/裁剪/覆写 widget 模板。
5. **每个交付面都要有证据**：声明的 tool / component / widget 必须有契约测试或可运行证据，UI 面按可验证性红线留视觉证据；引用解析失败、版本不兼容或宿主能力缺失时必须可见降级，不得静默伪造。每次新增面走语义化版本，破坏性变更升 major 并声明迁移。
6. **范式级迁移，不做一次性大爆炸**：本要求进入下一轮领域范式（5 套业务范式 `0.5.0`）的必过门，经 `domain-pattern` 的版本化、blueprint pin 与逐域迁移落地；0.5.0 迁移完成前，所有新增/修改的 Ability、pack 与 dashboard 立即按本原则审查。先用 `meeting` 与 `chat` 两个平台 Ability 各被 ≥2 个 pack 引用做样板验证，再推广到其他横向能力。
7. **一份能力，双面呈现（2027-01-02）**：同一份 manifest 单源事实，机器视图给 AI/构建者读完整 contract/toolkit/components/dashboards/verifiers 与版本，人类视图默认回答「一句话能帮我做什么 / 典型场景 / 可用入口 / 可交互预览」，技术规格折叠到「给开发者 / AI 读」。人类投影必须由 manifest 只读派生（`presentation?` + 既有字段，缺省保守派生），不得另写一套会漂移的文案；`presentation` 走 kernel fail-closed 校验并随版本发布。`#/abilities` 默认人类视角、可切建设视角，`#/abilities/:id` 保留全部机器可读规格。裁决见 `docs/adr/0040-ability-dual-presentation-single-source.md`。

## 资产耐久性范式（范式级，强制，2027-01-01）：规范只能发新版本，实现按规范增量重生

**规范层与实现层分离：`spec`（Ability 规范、领域范式、蓝图与验收判据、平台协议）只能发新版本、不得原地改写；`fact` 只追加；`artifact` / `derived` 可以按锁定规范重建。** 裁决见 `docs/adr/0039-asset-durability-contract.md`，操作手册见 `docs/tide/durability-contract.md`，策略见 `config/durability/policy.json`。

1. **规范锁**：`node scripts/durability.mjs check` 对版本化规范做语义摘要校验；同版本改内容（`IMMUTABLE_SPEC_MUTATED` / `SPEC_VERSION_NOT_BUMPED`）、版本回退、删除已锁规范都会被拦下；新版本/新文件只作提示，`--strict` 才升级为错误。改规范后用 `lock --write` 显式重锁。
2. **产物缓存**：`node scripts/durability.mjs plan` 按领域算内容 key，`rebuild --write` 只重建 stale/missing 的受管产物（复用 `domain-pattern` 构造器与 `@generated-by` 写保护）；未受影响领域零写入、算 cache hit，禁止为对齐范式做全仓大爆炸。
3. **Ability 规范 vs 实现**：`abilitySpecDigest` 只看语义规范，忽略 `entry` / `tests` / `evidence` 等实现绑定键；`classifyAbilityChange` 判定：同版本改写拒绝、只换实现 → `implementation-regeneration`（发新版本、`same-spec-new-version`）、语义变化 → `spec-change`（major 未声明 `compatibility.breaking` 拒绝）。`skills` 正文、contract、MCP/权限、工具 schema 属于规范，不能当普通产物重生。
4. **AI 与 Harness 分工**：强 AI 可在锁内自由重写实现/页面/受管生成物；规范变更必须显式 `ability-change` 判定 + 新版本 + 谱系；弱 AI/确定性 Harness 负责锁、边界检查、增量重建与 receipt。任何训练样本继续按 `id@version@digest` / `spawn_execution_id` 对齐，旧版本与旧样本不改写。

## 七、AI 长期协作的组织原则

1. **外置组织与知识**：长期约束放模式/材料/对象模板/记忆域，不塞进单次提示词；模式材料以 sha256 进入 `modeSnapshot`，对象实例由模板 pin 约束。
2. **参考规范，不锁死实现**：插件规范只规定最小契约（schema、阶段/门禁/角色、文档 pin、绑定），具体方法组合留给模式和客户。
3. **可追溯与可迭代**：模式、模板、材料、阶段覆盖、审批、实验裁决全部版本化/append-only 审计，Git 可 diff；改模板需升版本，不改已开始 sprint 的 `modeSnapshot`。
4. **让选择权归 AI/客户，平台打磨工程化**：平台提供推荐、实验、看板、门禁、能力装配与市场；选择哪个模式由 AI 或客户根据场景决定。

## 八、并行工作流与 CLI/API 入口

- 快速上手教程：`docs/tide/development-modes-tutorial.md`
- 操作与 CLI：`docs/tide/fast-sprint.md`、`packs/tide-guide/skills/tide-sprint/SKILL.md`、`references/sprint-internals.md`
- 三车道与流程模板：`docs/development-lanes.md` §十一、`docs/development-flows.md`
- 对象模板作者面：`facet object-template --help`、`docs/domain-solution-iteration.md`
- 看板与只读 API：`/sprint`、`GET /api/tide/sprint`（含 `modeExperiments`、`modeStats`、`stageOverrides`、`abilityBinding`、`workstreams`、`globalSlots`）
- 并行工作流 API：`GET /api/tide/workstreams`、`GET /api/tide/workstreams/run?id=&workstream=`（本地同源可写），`POST /api/tide/workstreams/create`、`POST /api/tide/workstreams/action`（`pause|resume|remove|recover|archive|cancel|auto-recover|edit|update|clone`）；存储 `<dispatch>/workstreams/*.json`、claims `<dispatch>/claims/*.json`、槽位 `<dispatch>/slots/*.lease`、落地锁 `<dispatch>/locks/*.lock`
- Mode 编排策略：`orchestration.strategy=batch|per-item|scope-stream|exploration-round`，`timebox=sprint|none`；`fast-sprint` 的 batch Run 才叫 Sprint；TDD/BDD/DDD/Discovery 不要求 Sprint。
