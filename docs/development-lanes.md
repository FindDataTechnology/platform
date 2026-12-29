# 目标驱动的三车道开发范式（Tide Development Lanes）

> 状态：v1.3（2026-12-28，§十一 补充阶段级方法组合与 hybrid 模式）。本文是 `tide-goal` / `tide-flow` / `tide-explore` / `tide-sprint` 技能、
> `openspec/config.yaml` 项目规则与 proposer 岗位编制的共同依据。
> 旧流程不是被推翻，而是被收窄到它真正擅长的场景：**深做（deep）**。

## 一、为什么要改（实测）

2026-12-20 对 `~/.facet/tide.db` 与 `openspec/changes` 的统计：

| 指标 | 实测 |
|---|---|
| 近 7 天（12-13 起）完成的 change | **224 个**（≈32/天），平均 3.5 张卡/change |
| 近 7 天完成卡（可算 claimed→settled 的 576 张） | 中位 **8.1 分钟**；p25 3.7 / p75 19.4 / p90 29.4 |
| 会话时长分布 | **34% < 5 分钟，57% < 10 分钟，77% < 20 分钟** |
| 归档总量 / 在途 | 1362 个已归档；当前 **113 个在途**（12-10~12-16 每天归档 24~58 个） |
| 在途 change 的 `story: none` 豁免 | **50 / 113（44%）**；归档里 99 个 |
| 归档名含 story-evidence / deepen / evidence | 53 个 |
| 已有 `tier: quick` 的 change | **0 个**（`server/tide-task-plan.js` 里有解析与计划函数，但没接进 dispatch / admit，是死代码） |
| 产品蓝图（46 份）里写了 `benchmark` 的 | **0 份** |

结论不是「AI 不够努力」，是**模式错了**：

1. **价值单位错位**：系统的最小工作单位是 OpenSpec change，proposer 按缺口清单机械地
   一个领域立一个小 change（story-evidence、deepen-*、carry-*-stories）。change 数量成了
   KPI，产品能力没有相应前进。
2. **BDD 退化成台账**：用户故事只剩 `stories:` 关联 id 和 `links-and-decl` 式的纸面证据；
   验收不再回答「哪条真实场景由红转绿」，而是「文件里有没有写那行字」。
3. **一套重流程套所有场景**：改一行 bug 与造一个核心能力走同样的 7 步
   （proposal/specs/design/tasks.yaml → implement → review → verify → merge → archive）。
   224 个 change 的治理开销，正是 57% 会话不到 10 分钟的镜像。
4. **人拍板拍在了错的地方**：人对每个 change 的「范围/合并」逐次点头，却从来没被问过
   真正的战略问题——目标是什么、凭什么世界级、往深做还是先做个 demo。
5. **自进化断在 archive**：归档即结束；下一轮等主人发令，或由 sweep 按缺口数字机械补账。

## 二、六条原则

1. **目标先于任务（Goal before task）**：深做的入口不是 change，是人和 AI 把目标聊透后的
   **目标契约（Goal Charter）**。聊不出「真实场景判据」和「世界级基准」就不立项。
2. **先分道，再动手（Route before work）**：任何需求先问一句
   **「往深了做，还是先做个 demo 看？」**（缺陷/小修直接走快修）。没有默认的「立个 change」。
3. **change 是能力切片，不是工作单位**：一个 deep change 必须是一块竖直切下的能力增量——
   让至少一条用户故事的 Given/When/Then 在真实数据上**由红转绿**。纯文档/测试/链接/
   台账的「纸面 change」不是 deep change。
4. **人拍板在方向，不在琐事**：deep 车道人只拍两次——**目标契约（含世界级判据）**与
   **战役路线（milestones）**。之后单个 change 的范围与合并由 AI + 机检闸自动完成，
   人可随时叫停但不必逐次点头。
5. **AI 自迭代（Self-evolution）**：目标契约 + 战役立好后，**AI 负责规划并推进下一轮**。
   每个 change 归档后必须产出「目标差距 → 下一个 change」并自动进队；不等主人下指令。
6. **世界级判据（World-class bar）**：软件复制成本为零——做不到全球领先的深做不做。
   目标契约必须写清前沿基线（frontier）、我们的差距（gap）、可验证的领先判据
   （lead_criterion）。说不出就先 demo 或调研，不立项深做。

## 三、三条车道

| | **deep（深做）** | **demo（先做个 demo 看）** | **fix（快修）** |
|---|---|---|---|
| 适用 | 新产品能力、核心体验、架构演进、要长期持有的东西 | 验证一个问题/方向，结果决定要不要深做 | 缺陷、CI 红、小改、文档漂移、批处理杂务 |
| 入口 | 目标对齐 → 目标契约 → 故事 → 战役 | 主人明确选「先做个 demo 看」+ 一个问题 | 直接派/直接修 |
| 工件 | `product-blueprints/<domain>.yaml` 的目标契约字段 + 故事；OpenSpec change（proposal/specs/design/tasks.yaml） | 无 OpenSpec change、无 tide 波次；`docs/demos/<slug>.md` 一页记录（问题、做了什么、看到什么、要深做还差什么）+ 可运行原型 | 无 change、无波次；改动 + 定向测试 + 提交信息；多条小修可并成一次维护提交 |
| 流程 | 目标契约 → 蓝图故事 → 战役（milestones）→ 厚 change → 派发 → 验收/合并 → 归档 → 下一轮 | 时间盒（≤1 天内）写原型 → 给主人看结果 → **升 deep 或丢弃** | 直接改 → 定向测试/CI → 提交；批量记一笔 |
| 谁拍板 | 目标契约一次；战役路线一次；之后自动 | 主人定时间盒与去留 | 无需拍板（碰架构/接口/安全则升级 deep） |
| 退出 | story acceptance 由红转绿并被真实证据绑定；归档 + 下一轮提案 | 出 go / no-go 结论，产物不伪装成生产代码 | 测试绿、提交落地 |

### 分道问句（唯一入口）

> **「这个是要往深了做（把目标和理念对齐后做成真正的产品能力），还是先做个 demo 看看？还是只是个小修？」**
> 每条附上你的推荐与代价（目标契约/战役/厚 change vs 半天原型 vs 直接修）。

- 缺省推荐：会影响核心体验/数据/架构 → **deep**；方向不确定、想先摸一摸 → **demo**；
  一句话说清的缺陷 → **fix**。
- 升级：demo 出 go 结论 → 把结论写成目标契约，进 deep。fix 过程中发现碰到模式/API/
  跨模块（>3 文件或改公共接口）→ 停下，改走 deep。
- 降级：deep 聊完发现根本不想长期投入 → 改 demo；战役里的小修 → fix。

### 快修（fix）不等于偷偷走重流程

fix 车道**不建 change、不开波次、不走 admit**：在隔离 worktree/分支直接修，跑定向测试，
提交说明写清「症状 / 根因 / 验证」。同一区域的多条小修并进同一次提交。若需要 audit
trace，在 `docs/fix-log.md` 记一行即可，不为一行代码造一个 change。

## 四、目标契约（Goal Charter）
写进 `product-blueprints/<domain>.yaml`（可选字段，机检器校验存在时的合法性）：

```yaml
benchmark:
  frontier: "全球最强的现有做法/产品/研究（具名、可核验）"
  gap: "我们现在差在哪（具体、可度量）"
  lead_criterion: "凭什么判定我们达到/超过它（真实数据上可验证）"
principles: ["不可妥协的理念/设计原则"]
anti_goals: ["做成这样也算失败的样子"]
```

配合蓝图已有的 `vision` / `problem` / `outcomes` / `out_of_scope` / `user_stories`。
人与 AI 先用 grilling 式对话把下面 7 项聊清（每问给推荐答案，能自己查的不问人）：

1. 现实问题（可量化）——今天发生什么、代价多大？
2. 给谁——哪个角色、什么场景？
3. 为什么现在——不做的代价是什么？
4. 成功判据——哪条故事/场景会从红变绿（真实数据，不是「能跑通」）？
5. 世界级基准——frontier / gap / lead_criterion 三件套。
6. 理念/原则——哪些做法绝不牺牲？
7. 不做/反目标——out_of_scope 与 anti_goals。

契约全文必须打印在对话里给人确认（**对话即读面**）；确认后才写盘并跑
`node scripts/check-product-blueprint.mjs --strict product-blueprints/<domain>.yaml`。

## 五、战役（Program）与 change 体量

**战役** = 目标契约之下的里程碑序列。每个 milestone 是一个可独立演示的能力增量，
落成 1 个（或少数几个）**厚 change**。战役路线一次拍板，之后 AI 逐块推进。

**deep change 的最低体量（不合格就不立项）**：

- 关联至少一条用户故事（proposal frontmatter：`lane: deep` + `stories: [...]` + `## Stories`）；
- 至少让该故事的一个 Given/When/Then Scenario 在真实数据上由红转绿；
- 交付能力增量（代码/行为），不是只写文档/测试/链接/规格补记；
- 预计工作量 ≥ 半天 agent 工时（典型 ≥2 张实质 implement 卡或 ≥4 个文件）；
  小于此 → 并入同战役的相邻 change，或走 fix；
- 世界级判据写在 proposal 的 Why 里：这个 change 推进了哪条 `benchmark`/哪个里程碑。

**反碎片（硬约束）**：

- 一个能力切片一个 change；同一战役同时最多 2 个在途 change（其余排队）。
- 禁止为 `story-evidence` / `deepen-*` / `carry-*-stories` / 纯规格补记单独立 deep change；
  这些要么是某个能力 change 的副产品，要么是 fix。
- 不为「先占个坑」立空 change；不做「一行代码 + 全套四件套」。

## 六、自进化回路（AI 自己规划与实现）

1. **立项**：`tide-goal` 产出/确认目标契约与战役（人拍板）。
2. **推进**：proposer 按「目标契约 vs 现状」选离目标最远的一块，立一个厚 change；
   `tide dispatch` 派发；gate/admit 通过后 steward 合并归档。
3. **归档不等于收工**：归档时必须产出 `openspec/changes/<id>/next.md`（或在蓝图 `history`
   记一笔）：「哪条故事转绿了？离目标还差什么？下一个 change 是什么？」——自动进队。
4. **不等指令**：proposer 的每一回合优先消费战役里已批准的下一步，自动提案+点火；
   只有目标冲突、预算/WIP 超限、或主人叫停才停。
5. **对外汇报**：人看到的是「目标进度 + 证据 + 下一步」，不是逐 change 的审批单。

## 七、治理成本对照

| 场景 | 旧 | 新 |
|---|---|---|
| 改一个 bug / 小修 | 立 change + 4 artifact + 3 卡 + admit + archive（小时级流程） | fix：直接修 + 测试 + 提交（分钟级） |
| 先验证一个想法 | 也要装成正式 change | demo：半天原型 + 一页结论，不污染规格 |
| 做核心能力 | 拆成 N 个小 change，每个 8 分钟 | 目标契约 → 战役 → 厚 change，一个 change 顶过去 5~10 个 |

## 八、机检与落地位置

- `packs/tide-guide/skills/tide-goal/SKILL.md`：目标对齐 + 分道 + 目标契约定稿。
- `packs/tide-guide/skills/tide-flow/SKILL.md`：按道分流；deep 是唯一走完整 7 步 + 第 8 步自迭代的道。
- `packs/tide-guide/skills/tide-explore/SKILL.md`：蓝图共创带目标契约三件套。
- `openspec/config.yaml`：`context` + `rules`（proposal/specs/design/tasks）注入所有 OpenSpec 工件指导。
- `lib/blueprint-rules.js`：`benchmark` / `principles` / `anti_goals` 合法性；`lane: deep` 必须关联故事。
- `fleet-packs/tide/tide-coding-roles`：proposer persona 与岗位技能改为「厚 change + 自迭代 + 拒绝纸面 change」。

## 九、怎么知道改对了（指标）

- **change/日** 从 ~32 降到个位数，且 deep change 的 acceptance 均为故事 Given/When/Then 判据；
- 完成卡中位会话时长从 8.1 min 提升到 ≥30 min（厚 change 的真实信号）；
- 在途 change 的 `story: none` 占比从 44% → <10%（且都是合法 fix/基建豁免）；
- 每份被深做的蓝图都有 `benchmark` 三件套；每个归档 change 都有 `next.md`；
- 人拍板次数从 3 次/change 降到 ≤2 次/战役。

## 十、特殊处置：发布 × 快修联用（2026-12-21 定）

「这东西上线了吗 / 我这边能不能用」这一类问题不走 deep，也不是普通 fix：**先取实证，再按需补代码，一次走完**。

### 1. 判线上只认实证

判「线上是什么状态」必须读 `origin/main` 的部署清单 + 集群/线上实际读数（`kubectl get deploy`、用户可见面的 `curl`、镜像内 in-pod 探测）。
**不得**拿本地旧克隆、本地未推送的分支或记忆里的上一次结论当线上事实——本地克隆落后几十个提交是常态，据此下结论必错。

### 2. 「完成」的门槛是用户可见面能跑

完成 = 在用户实际会碰到的那个面上可运行：能安装、能运行，并且本地或线上至少一侧实测过。

以下都**不算**完成：

- 只进了 main / 只推了分支；
- 只在帮助页、引导文案、市场列表等展示层出现；
- 只过了单测 / 只过了 lint；
- 镜像滚了 tag 但功能读面查不到、装不上、跑不动。

AC 是判据不是台账：**至少有一条 AC 必须落在用户可见面**（一条真命令、一次真安装、一段真读数），其余才可以是纯函数与文案。

### 3. tag 是挂载语义，不是需求颗粒度

tag 挂在用户身上、与用户绑定，不是「一个功能一个 tag」。
因此：**禁止**把「新发 tag / 改 tag」当作上线前提、完成条件或需求拆分单位来陈述；功能该不该上，看的是镜像与清单是否已到用户可见面，不是 tag 有没有新建。

### 4. 处置方式：一次发布 + 一次快修，不反复请示

`paas-release`（出片 → ccr 实证 → GitOps 滚清单 → ArgoCD 同步 → in-pod 实证）与 **fix 车道**（不建 change、定向修 + 定向测试 + 提交）**联用一次走完**，不逐次回来问「要不要发」「要不要改 tag」。
只有碰到架构/公共接口/安全边界，才按 §三 升级到 deep。

记账：`docs/fix-log.md` 各记一行（症状 / 根因 / 验证）。

### 5. 反例（2026-12-21，主理人团队）

现象：change 的 22 条 AC 全绿、镜像已滚到带前端文案的 tag、帮助页里能看到「主理人团队」，但 `facet search facet-steward-team` 返回无匹配、镜像内没有任何 `*.seed.json`、`POST /api/fleets/from-template` 无从建队——岗位全是空的。

根因：22 条 AC 只验在 lib 纯函数与前端文案上，没有一条验「装起来能跑」；团队包只以 `docs/fleet-templates/*.seed.json` 存在，没进镜像的 `packs/`，启动自举也只 upsert 安装行（那是 `knowledge`/`memory` 这类显示态包的口径），而团队包的五岗是真人设，必须在 catalog 里实化才解析得到。

补法（fix 车道）：团队包随镜像出厂 + 启动经 `installPack` 同一条链安装 + 一条闸（清单合法 / 岗位覆盖 / 种子与包不许两份各写）。

教训一句话：**AC 全绿不等于能用；判据必须有一条钉在用户可见面上。**

## 十一、开发模式插件：快捷开发模式（fast-sprint，2026-12-28）

三车道（`deep` / `demo` / `fix`）回答目标怎么走，内置流程模板回答一个 change 的节点拓扑；**开发模式插件**回答「一批实时缺口如何组织成 sprint、给执行会话配什么材料与默认执行参数」。内置模式库：`fast-sprint`（Scrum 敏捷交付）、`bdd`（Given/When/Then）、`spec-driven`（规格/契约）、`ddd`（领域建模/限界上下文）、`discovery`（探索取证与决策）、`tdd`（红→绿→重构）、`hybrid`（阶段级组合 Discovery→DDD→BDD→TDD→验证→DevOps）：

- **规划**：`facet sprint plan/loop` 用 `lib/goal-loop-scanner.js` 实时扫描蓝图故事与活跃 change 缺口（不读历史 changes 台账），按 `modes/<id>/mode.json` 的 `planning.sources/selection/groupBy/capacity/limit` 选择；fast-sprint 按 `blueprint` 轮转分组，默认 18 并发、单批最多 200 包，`sprint.storyGroups` 与 `packet.group` 记录 story 分组。
- **材料、文档、方法层与绑定**：模式 `prompt` 与 `materials` 以 sha256 快照进 `sprint.modeSnapshot` 并注入每个 packet 提示词；`documents` 固定模板 `{id,version,digest}` 并可选声明输出 `path`（支持占位符，禁止绝对路径/`..`）与 `format: "file"|"object"`，并声明 `scope: "domain"|"packet"|"run"`（缺省 `packet`；只有 `solution-design.capability-solution` 为 `domain`，对象库领域覆盖与 `doc-pipeline check/sync` 只检查 `domain` 作用域，不再用 modeId/kind 特判）；`when` 只声明适用条件，`required:true + when` 表示条件命中即必选（未命中为 `not_applicable` 不阻断），`required:false + when` 明确为仅提示；`fast-sprint.architecture-impact` 为 `required:true, when:"architecture_changed"`，命中时缺文档阻断；内置八种模式（`fast-sprint` / `bdd` / `ddd` / `discovery` / `spec-driven` / `tdd` / `hybrid` / `solution-design`）的文档均为 `format=object`，其中五个方法分别固定专用模板 `doc-bdd-scenarios` / `doc-ddd-domain-model` / `doc-discovery-brief` / `doc-spec-driven-spec` / `doc-tdd-test-plan`，并共享 `doc-change-summary`，另有 `solution-design` 固定 `doc-capability-solution` 模板并绑定 `objects/instances/{domain}-solution`；`format=object` 的文档在 packet 启动时初始化 `instance.json` draft 骨架，完成时用 object-template 引擎校验模板 pin/blocks schema/占位符/refs/review 状态（`invalid` 会阻断），`file` 文档校验存在且非空；模式校验还会核对 pin 与 `objects/registry/index.json`；`method` 声明阶段/门禁/角色与 `bindings`（fd-memory 的 keyBy/scope/read/write 与 A2A channel/notifyOn），每个阶段还可声明可选 `method`（阶段级方法标签，如 Discovery/DDD/BDD/TDD/DevOps）、`practices`（实践要点列表）与可选 `role`（引用 `method.roles[].id`，声明阶段责任角色，注入阶段提示词并在 `stageProgress` 与看板展示），随快照固定并注入提示词、进入 `stageProgress` 与看板详情；`hybrid` 模式把 Discovery→DDD→BDD→TDD→持续验证→DevOps 按阶段组合，并绑定探索简报/领域模型/行为规格/测试计划/变更摘要五个对象文档与 `method-review` judge 门禁；`hybrid` 用 `documents-stage` 阶段级文档门禁（`discover-docs`/`model-docs`/`specify-docs`/`implement-docs`/`delivery-docs`）分别只校验绑定到该阶段的必选文档并把缺失归因到对应阶段；auto gate 支持 `result-done` / `documents-required` / `documents-stage` / `verify-command` / `integration-verify` 或 shell `command`，packet 写 `gateResults`/`documentResults`，集成后回写 integration gate；required manual/judge gate 未批准阻断，通过 `facet sprint approve --id <sprintId> --packet <pktId> --gate <gateId> [--by who] [--note text] [--revoke]` 记录带审计的 `gateApprovals`/`gateApprovalLog` 并驱动 `verify_failed ↔ awaiting_integration` 状态流转；judge gate 可用 `judge: {command?|harness?, rubric?, timeoutMs?, auto?}` 声明自动评审器，`facet sprint judge --id <sprintId> --packet <pktId> --gate <gateId> [--command ... | --harness ...]` 执行：command 通过 stdin/env `TIDE_JUDGE_CONTEXT` 接收 `tide-judge-context/1`，harness 调用 `facet chat --json`；只接受严格 JSON 裁决（`approved`/`decision` + `summary`/`score`/`findings`），命令失败/超时/无效输出 fail-closed 不改审批，成功裁决写 `gateJudgeRuns`/`gateResult.judge` 并经同一裁决内核写 `gateApprovals`/`gateApprovalLog`；内置 `hybrid` 的 `method-review` 默认配置 `harness: "doubao"` 与 `auto: true`（`sprint run/loop` 门禁评估时异步自动评审，`FACET_SPRINT_AUTO_JUDGE=0` 可关闭，拒绝/失败停在 `verify_failed`）；`method.stageExecution: "serial"` 支持阶段断点串行执行（`hybrid` 已启用）：每阶段独立会话轮次/提交/阶段门禁，记录 `stageIndex` 与 `stageResults`；阶段提示词注入已完成阶段交接（summary/commit/文档/阻断门禁）及当前阶段上次阻断上下文，`stageProgress` 投影 `marker/summary/commitSha/gateBlocking/detail`，看板阶段列表显示阶段摘要与阻断门禁；`facet sprint reopen --id ... --packet ... --stage <stageId> [--by who] [--note text] [--force]` 支持未集成串行包显式回退到指定阶段：备份旧 HEAD 到 `refs/facet/reopen/<sprint>/<packet>/<ts>`，worktree reset 到该阶段前提交，原阶段结果与 commit 快照写入 `packet.stageHistory`，清空该阶段及后续门禁审批与文档结果并回到 queued；`stageHistory` 经 `/api/tide/sprint` 暴露并在看板展示回退记录；中间门禁阻断时保留 worktree/session，审批后回 `queued` 并在下一轮跳过已完成阶段进入下一阶段，中间态包不参与 cleanup/回收/集成，末阶段通过全量门禁后才 `awaiting_integration`；`integrate` 跳过仍有非 integration 阻断门禁的 `verify_failed` 包，已集成/落地包审批冻结；本地 `/sprint` 看板详情直接提供 manual/judge 批准/撤销与审批记录（`POST /api/tide/sprint/approve`，仅本地 loopback 无登录姿态注册并做同源校验，托管模式只读不挂写路由）。工作包还支持人工责任层：`ownership`（assignee/assignedBy/assignedAt/action/note）与 `ownershipLog`（append-only at/action/from/to/by/note），`facet sprint owner --id ... --packet ... --action <claim|assign|takeover|release> [--to who] [--by who] [--note text]`、看板详情或 `POST /api/tide/sprint/ownership` 可认领/转交/接管/释放；他人已认领返回 `OWNERSHIP_CONFLICT`，接管必须填写理由且保留原 owner 在审计 `from`，`integrated/landed/no_changes` 冻结，托管模式 `capabilities.ownership=false` 且不注册写路由。
- **执行**：共享 sprint 内核（18 槽、每包独立 worktree + 持久 ACP 会话、额度同会话续跑、串行集成、自动落 main、`/sprint` 看板与只读 API），模式只声明差异，不分叉内核。
- **批次集中验证（centralVerify，2026-12-30）**：`modes/fast-sprint/mode.json` 的 `execution.centralVerify = {command:"node scripts/tide-sprint-central-verify.mjs", timeoutMs:4200000, batchSize:6, required:true}` 把验证从「每包自己在集成树跑 `--verify-command`」改为「整批合并进 sprint 集成分支只做 merge + `git diff --check`，integration 门禁置 `pending`；累计未落地 integrated 包达到 `batchSize` 或 run 收尾时，在基于最新远端 main 的 landing 工作树对整批只跑一次集中验证」。集中验证默认由脚本生成公开快照推到 GitHub 公开仓独立 `preview/tide-sprint-<sprintId>-<batchId>` 分支，`gh workflow run tide-sprint-verify.yml`（fast-sprint 专用 GitHub Actions 闸，覆盖 lint/语法/镜像模块/内置能力清单/开发模式与 sprint 内核测试）并等待真实 run 结论，输出 `tide-sprint-central-verify/1`（runId/runUrl/conclusion/jobs）；通过后先把 `tide-sprint-central-verification-record/1` 证据 JSON 提交到 `docs/tide/sprints/<sprintId>/central-verification-<batchId>.json`（含 verifiedCommit/evidenceCommit/landedSha 与完整 verifier），再 push remote main 并把本批包 integration 门禁置 `passed`、写 `landedAt/landedSha`。失败/超时 main 不前进，写 `sprint.integration.verifications` 与 `lastLandError`、门禁置 `failed`；同一 run 不并发/重复跑 CI，无新集成包时不自动重试，只有新集成包或手工 `facet sprint land` 才重试；脚本无本地绿色回退并清理 preview 分支/临时目录/本 refs/preview。未配置 `execution.centralVerify` 的模式/旧 sprint 快照保持原来的包级 `verify` 行为；既有运行中的 sprint 因 `modeSnapshot` 已冻结，新配置只对后续新规划 sprint 生效。详见 `docs/tide/fast-sprint.md`「批次集中验证」。
- **选择面与查看**：`facet mode recommend --goal "..." --repo .` 或 `sprint plan --mode recommend --goal "..."` 按目标给 AI/客户排序建议（默认附带历史 sprint 效果：完成率 `finished>=3` 时按 `[-2,2]` 加到推荐分，reason 显示历史完成率；候选 `history.stages` 给出规范化阶段证据，reason 追加最低通过阶段/阻断率/平均耗时/高频阻断门禁，只解释不改分，`--no-history` 关闭，`--sprint-dir` 指定历史目录）；候选 `history.a2a` 给出 A2A 投递健康（attempts/delivered/failed/skipped/deliveryRate/topFailures），reason 追加投递与失败事件证据；`facet mode stats [--sprint-dir]` 查看按模式汇总的完成率/重试率/平均耗时/文档问题/门禁失败、A2A 投递统计 `a2a`（从 packet.a2aLog 聚合 attempts/delivered/failed/skipped/deliveryRate/events/topFailures）与阶段级 `stages`（尝试/通过/阻断/失败/通过率/阻断率/失败率/平均耗时/高频阻断门禁；聚合当前 `stageResults` 与 `stageHistory` 旧结果）；`facet mode init <id> [--from <base>]` 基于现有模式脚手架自定义模式（写 `extends` 最小 manifest 并校验，已存在需 `--force`）；模式 manifest 可声明 `extends` 继承基础模式：`planning`/`execution`/`prompt` 合并、`materials`/`documents`/`method.stages|gates|roles` 按 id 覆盖或追加、`bindings` 递归合并，快照带 `extends`/`lineage` 并显示在 `/sprint` 看板（环/缺基础/越界材料 fail-closed）；`facet mode list|show|validate|use <id> --repo .`；`facet mode use` 校验后写 `~/.facet/dispatch/dev-mode`（`TIDE_DEV_MODE`/`TIDE_SPRINT_DEV_MODE` 环境变量优先），泵 `scripts/tide-sprint-supervisor.mjs` 下一批使用；看板 `http://127.0.0.1:3155/sprint` 展示每包阶段/门禁/文档进度，只读 API `GET /api/tide/sprint` 暴露 `stageProgress` / `gateResults` / `documentResults` / `memoryBinding` / `a2aNotification` 与 `modeStats`（按模式聚合的历史效果），看板顶部展示当前模式历史完成率与阶段效果摘要，详情抽屉展示模式历史行及每个阶段的通过率/阻断率/平均耗时/高频阻断门禁。
- **模式模板分享与推荐策略**：`facet mode export <id> [--out file]` 导出 `tide-development-mode-bundle/1` 分享包（`mode.json` + 模式目录材料文件，含引用元数据、上限 200 文件/5MB/文本）；`facet mode import <bundle> [--id newId] [--force]` 校验安全路径与模式继承后在目标 `modes/` 安装（覆盖前备份、失败回滚）。`facet mode recommend --strategy balanced|reliability|speed` 在原有关键词/历史完成率之上追加策略分：`reliability` 看历史完成率、A2A 送达率与关注率（±5 内），`speed` 看历史完成率与平均耗时（±5 内），默认 `balanced`，候选输出 `strategyScore` 并在 reason 标注策略加分。
- **自定义对象模板作者面**：公司可用 `facet object-template init <id> [--version X.Y.Z] [--title ...] [--repo .]` 在 `objects/templates/<id>/<version>/` 生成 `template.json` / `blocks.schema.json` / `prompt.md` 脚手架，编辑后 `validate <packageDir|id@version>`（或 `validate --all`）与 `publish <packageDir>` 写入 `objects/registry/index.json`；`list` / `show <id[@version|@latest]>` / `diff <fromRef> <toRef>` / `replace <oldRef> <newRef>` 支持版本查看、差异比较与旧版本 `deprecated`/`replacedBy` 标记。对象库根解析顺序：`--root` > `<--repo>/objects` > `--runtime` > `FACET_OBJECTS_ROOT` > `<DATA_ROOT>/objects`（已有 registry）> `<cwd>/objects`；`--runtime` 选中用户级运行态 overlay，首次 `publish --runtime` 会先种子拷贝当前 release 内置对象库再发布自定义模板，供 `/api/object-documents` 与运行时直接读取；模板随仓库 Git 管理，同版本同内容发布幂等、同版本不同内容拒绝（`TEMPLATE_VERSION_IMMUTABLE`），升级必须提高版本；在自定义模式 `documents[]` 中以 `show` 返回的 `digest` 固定 `{template:{id,version,digest}, format:"object"}` 后，`facet mode validate` 会校验该 pin，packet 启动时用同一对象库初始化并校验 `instance.json`。`facet object-template validate --all --repo .` 默认检查模板完整性/摘要与未发布孤儿，`--deep` 追加检查 instances 实例与 modes 文档计划。
- **绑定运行态**：fd-memory 绑定解析 scope/key_by/key_value 并注入提示词与子进程 env `FACET_SPRINT_MEMORY_SCOPE/KEY_BY/KEY_VALUE`；A2A 绑定在 `packet_blocked`/`packet_failed`/`verify_failed`/`packet_ready`/`packet_integrated` 生命周期事件发送 JSON-RPC `message/send`（进入 `awaiting_integration` 发 `packet_ready`，手动或自动集成成功发 `packet_integrated`，payload 带 `integratedAt/integrationBranch/integrationHead`；后续 skipped 通知不覆盖已有非 skipped 的 `a2aNotification`），端点按顺序解析：`bindings.a2a.ownerEndpoints[packet.ownership.assignee]`（`routedBy=owner`，owner id 大小写不敏感/去空白/≤120 字符，映射为 http(s) URL）→ `bindings.a2a.roleEndpoints[当前阶段责任角色]`（`routedBy=role`）→ `bindings.a2a.endpoint`（`binding`）→ `FACET_A2A_ENDPOINT`（`env:default`）→ 按 channel 的 `FACET_A2A_ENDPOINT_<CHANNEL>`（`env:channel`）；payload 除状态/错误外还带 `stage/stageTitle/stageStatus/stageRole/stageRoleTitle/stageResponsibility/owner/ownership/blockingGates`（先按人工负责人、再按阶段角色定位责任人），通知结果（`packet.a2aNotification`）记录 `routedBy/owner/roleId/endpoint`，无 endpoint 记录 skipped 不阻断；A2A 投递默认对网络错误与 408/429/5xx 进行有界重试（`FACET_A2A_RETRY_ATTEMPTS` 默认 2、上限 5；`FACET_A2A_RETRY_DELAY_MS` 默认 500ms、按尝试次数线性退避，4xx 不重试），结果带 `transportAttempts`；每次投递（含 skipped）追加到 `packet.a2aLog` 审计（最近 50 条，字段 at/attempt/event/ok/skipped/reason/status/routedBy/owner/roleId/endpoint/transportAttempts/error/reply），漏发或失败可用 `facet sprint notify --id <sprintId> --packet <pktId> --event <event>` 手工补发；`/api/tide/sprint` packet 同步输出 `responsibility` 供看板与智能体读取。；投递失败（非 skipped）进入 `packet.a2aOutbox` 待补偿队列（初始 attempts=1，`FACET_A2A_OUTBOX_MAX_ATTEMPTS` 默认 3、上限 10；`FACET_A2A_OUTBOX_MAX_PER_CYCLE` 默认 5；`sprint run/loop` 每轮自动补偿，达到上限标记 `dead` 不再自动重试，手工成功会消解对应 pending/dead 条目；结果写入 `a2aLog` 的 `source=outbox/outboxId`）；响应支持结构化回执 `tide-a2a-receipt/1`（JSON 文本或 `{receipt}` 包装，字段 ackId/status=accepted|in_progress|done|rejected/assignee/note/at，写入 a2aLog.receipt 并计入 `modeStats.a2a.receipts`）；本地 `/sprint` 看板可经 `POST /api/tide/sprint/notify` 手工补发（capabilities.notify，loopback+同源）
- **技能与文档**：`packs/tide-guide/skills/tide-sprint`（`tide-sprint` 技能 + `references/sprint-internals.md`，随 `tide-flow` / `tide-dispatch` / `tide-status` / `tide-merge` / `tide-goal` / `tide-onboard` 的转接说明）；完整操作见 `docs/tide/fast-sprint.md` 与 `docs/development-flows.md`「开发模式插件」；开发哲学/模式选择/阶段覆盖/实验闭环的 canonical 手册见 `docs/tide/development-philosophy.md`。
- **领域方案文档自迭代**：`scripts/domain-docs-patrol.mjs` 以确定性巡检核对 17 个领域的 canonical capability-solution 实例（模板 pin/结构/引用/技能），无 LLM 调用；`--enqueue` 仅给缺口领域生成 `openspec/changes/domain-docs-<domain>`（proposal frontmatter 带 `domain`），由 `solution-design` 模式（review 阶段，输出 `objects/instances/{domain}-solution`，固定 `doc-capability-solution@1.1.0` 摘要）或 fast-sprint 消费，恢复 ok 后不再入队；完整闭环与边界见 `docs/domain-solution-iteration.md`。
- **能力装配、跨 Sprint 实验、阶段覆盖与模式市场（2026-12-29）**：`method.bindings.abilities` 声明 `{packs,skills,note}`（≤20 项，继承合并；skills-only 会在全部仓库 pack manifest 中解析），计划期扫描 `packs/*/manifest.json` 生成 packet `abilityBinding`（available/missing 清单）并把缺失提示注入提示词、把 packs/skills 注入执行会话 env（`FACET_SPRINT_ABILITY_PACKS/SKILLS/NOTE`）；缺能力时不得伪造，看板与 API 展示。`facet mode experiment start|status|stop`（start 可加 `--activate` 同时切 active=auto）及 `facet mode use auto`（supervisor 原样传递 `--mode auto`，泵按实验或推荐器自动选模式） 做跨 Sprint 对照实验（`tide-mode-experiment/1`）：`sprint plan --mode auto/recommend` 命中运行中实验时按 `fnv1a(experimentId:sprintId)` 加权确定性分流并记录 `sprint.modeExperiment`，统计只按该实验的 sprint/变体隔离聚合，达到 minSamples 且已有完成记录后按 completionRate/attentionRate/retryRate 护栏判断，突破时自动切到 `fallbackMode` 并记录 `fallbackFrom/guardrailReasons`。`facet sprint stage-override` 与本地 `POST /api/tide/sprint/stage-override` 支持未集成包按阶段覆盖 method/role/practices/exitCriteria/note，写 `packet.stageOverrides` 与 append-only `stageOverrideLog`，下一阶段提示词/责任/进度投影按 `effectiveMethod` 生效，不删除或绕过门禁，integrated/landed 冻结。`facet mode market publish|list|install|check|update` 提供模式分发层：静态 registry（`tide-development-mode-registry/1`）、sha256 完整性、可选 Ed25519 签名（公钥按 keyId 校验、`--require-signature` 强制）、semver 版本约束、模式继承依赖与对象模板依赖的递归解析（缺失 fail-closed），失败/升级保留备份回滚。
- **边界**：模式库不替代 deep 的目标契约/厚 change，也不走 backlog 波次；judge 门禁已支持外部评审命令与本地 ACP harness 自动评审（`facet sprint judge`，裁决与失败都落 `gateJudgeRuns`，无效输出 fail-closed），人工仍可通过 `sprint approve` / 看板覆盖裁决，但内核不绑定任何模型供应商 SDK；模板渲染仍由 object-template 工具/前端负责，Tide 负责对象实例初始化与校验；fix 车道（定向修 + 测试 + 提交）与 deep change 的 `flow_template` 选择保持原规则。

## 内置开发流程模板

三车道决定目标怎么走；已立 change 的执行拓扑由版本化流程模板决定（完整 `tide-full` / 简易 `tide-simple` / 环境依赖 `tide-env-gated` / 快修 `tide-hotfix` / 确定性收口 `tide-closeout`），选择规则见 `docs/development-flows.md`。查看命令：`tide flow list`、`tide flow show <id|alias>`、`tide flow resolve <changeId>`。

## 证据链职责（CI 原始材料 → 受管映射 → verify 证明）

CI 与 verify 解耦，任何岗位不得把「CI 跑绿」直接当成 Tide 的验收证明：

- **CI（GitHub Actions）**：只运行 E2E 并把截图/视频/日志作为 artifact 上传（`.github/workflows/e2e-raw-evidence.yml`），不接收 `change_id`/verdict/客户视图配置。
- **验证岗（verifier）**：`tide-import-raw-evidence.mjs` 导入 raw 并校验来源 → `tide-map-evidence.mjs --init-map` 在 `openspec/changes/<change>/notes/verify-evidence-map.json` 生成 DRAFT → 人工确认场景语义/`evidenceMode`/可见性/客户视图并把 `verdict` 改成 `pass` → `--check` 干跑 → 映射构建 `verify-evidence-bundle/1` 与 `mapping-resolution.json` 等快照 → `tide-regate --role verifier` 落 gate；岗位技能 `tide-ci-evidence-mapping`（pack）与 `tide-evidence`（guide）。
- **审核岗（reviewer）**：只读核对映射、bundle、`import-receipt.json`、`mapping-spec.json`、`mapping-resolution.json` 与客户视图；DRAFT/映射无效/缺快照/映射过期（stale）/provenance 对不上或 mock 冒充真实一律 BLOCK。
- **主理人（steward）**：只合并 gate 的 `verify-evidence-bundle` 为 pass 且证据链快照完整的 change；归档保留 `notes/verify-evidence-map.json` 与 `notes/verify-evidence/`，不得手改快照或绕过 gate。
- **看板**：`#/tide?view=evidence` 看客户可见证据，`#/tide?view=mappings` 看受管映射生命周期/规则/解析统计/错误；`GET /api/tide/evidence-mappings` 只读服务端配置的单一工作区（`TIDE_WORKSPACE`/`FACET_WORKSPACE`/启动 cwd），不接受任意路径。契约与命令见 `docs/verify-evidence-bundle.md`。

## 模式文档闭环（第二轮，2026-12-29）

- **运行态文档产出台账**：`lib/development-document-ledger.js`（`tide-mode-document-ledger/1`）只读聚合 sprint 记录里的 `packet.documentResults`/`documentAutofill`，按 mode、Workstream、Run、template 汇总实际文档状态、模板 pin、自动起草、verify 回执与模板漂移（实例 pin 不一致 `instance_pin_mismatch` 或 registry 摘要变化 `registry_pin_changed`）。看板 `/sprint` 的「并行工作流」面板底部展示台账；只读 API `GET /api/tide/document-ledger?workstream=&mode=&template=`，`GET /api/tide/workstreams` 同步携带 `documentLedger`；CLI `facet workstream documents [--id ...] [--mode ...] [--template ...] [--sprint-dir ...]`。
- **阶段覆盖文档需求**：`facet sprint stage-override` / `POST /api/tide/sprint/stage-override` 新增 `addDocuments` 与 `replaceDocuments`（CLI `--add-documents`/`--replace-documents` 接受 JSON 或 `@file`）：文档必须声明完整 pin `template:{id,version,digest}` 且通过 registry 校验、id 不可重复；`replaceDocuments: []` 显式移除该阶段文档。覆盖后的 `effectiveDocuments` 统一驱动阶段提示词、阶段交接、对象初始化/自动起草与门禁 `documents`。每次覆盖按阶段原子替换旧覆盖记录（append-only `stageOverrideLog`），`--clear` 清除；integrated/landed 冻结。
- **模式市场随包对象模板**：`facet mode market publish` 将模式文档引用的对象模板（`objectTemplates: [{id,version,digest,files}]`）内嵌进 bundle，registry 条目记录 `bundledTemplates`；`market install/update` 在目标 repo 缺失对应模板时自动发布并校验摘要（同版本异内容仍 `TEMPLATE_VERSION_IMMUTABLE`），未随包且缺失时预检仍返回 `MODE_TEMPLATE_DEPENDENCY_MISSING`；导出导入同样携带模板。
- **阶段文档矩阵**：`facet mode compare` 每个模式新增 `documents`、`documentsByStage`、`stageDocuments`（按 stageFlow 顺序列出各阶段文档的 scope/required/when/format/template pin），不再只返回文档数量。

## 模式文档治理与模板升级闭环（第三轮，2026-12-29）

- **台账处置建议**：`tide-mode-document-ledger/1` 的每条文档新增 `templateDeprecation`（模板 deprecated 与 `replacedBy`）与 `remediation`（`migrate_instance` / `upgrade_template` / `fix_document` / `produce_document` / `inspect_registry_integrity` 等建议及原因），summary 新增 `templateDeprecated` / `actionable`；`/sprint` 台账展示弃用模板与处置标签。
- **模式文档 pin 升级**：`facet mode upgrade-documents [--id <mode>] [--to <templateId@version>] [--write] [--repo .] [--dir modes]` 扫描 `mode.json` 的 `documents[].template`，默认按 registry `replacedBy`（可追踪多跳替换链）生成 dry-run 计划，`--write` 原子改写并校验有效模式快照，失败回滚；目标模板 deprecated、digest 漂移或目标 id 不一致 fail-closed。
- **Packet 对象文档迁移**：`facet sprint document-migrate --id <sprintId> --packet <pkt> [--doc <docId>] [--to <templateId@version>] [--fill] [--write] [--by who] [--note text] [--dir dir]` 与本地同源 `POST /api/tide/sprint/document-migrate`：对未结束包（`integrated/landed/no_changes` 冻结）逐文档升级 worktree 内 `instance.json`，同步改写 `packet.documents` 与 `packet.stageOverrides` 中的模板 pin、刷新 `documentResults`，并追加 `packet.documentMigrations` 审计（from/to/nextVersion/filledFields/resultStatus/by/note）；默认 dry-run，`write` 才落盘与保存记录；`modeSnapshot` 保持不可变，新批次沿用模式级声明直到 `mode upgrade-documents`。
- **边界**：模板升级不修改历史已落地记录与已开始批次的 `modeSnapshot`；升级只在显式命令/写请求下发生，失败（`UPGRADE_INVALID` / `PACKET_FROZEN` / `TARGET_TEMPLATE_DEPRECATED` / `TEMPLATE_PIN_DRIFT`）不产生部分写入。

## 对象库运行态文档视图与字段级诊断（第四轮，2026-12-29）

- **台账字段级诊断**：`tide-mode-document-ledger/1` 的文档 `object.issues` 保留对象模板校验的 `{code,path,message}`（最多 12 条），无效文档的 `remediation.fields` 暴露待修复字段路径；summary 新增 `remediationCounts`（按 `fix_document`/`migrate_instance`/`upgrade_template`/`produce_document`/`complete_document` 等动作计数）。`/sprint` 台账直接展示无效文档的字段路径与消息。
- **台账深层过滤**：`GET /api/tide/document-ledger` 新增 `?status=&action=&sprintId=&packetId=`，`facet workstream documents` 新增 `--status/--action/--sprint/--packet`；按文档状态/处置动作过滤时只保留命中文档并重算 Run/Packet 计数，`filters` 回显全部过滤条件。
- **对象库接入运行态产出**：`GET /api/object-documents` 合并 `summarizeDocumentLedgerForObjects` 紧凑视图（summary、`byMode`、`byTemplate`、按处置优先级排序的 `actionables` 前 60 条），counts 新增 `runtimeDocumentRuns/runtimeDocuments/runtimeDocumentPresent/runtimeDocumentRequiredMissing/runtimeDocumentInvalid/runtimeDocumentDrift/runtimeDocumentDeprecated/runtimeDocumentActionable`，每个 `modes[]` 带 `runtime` 统计；`#/objects` 展示「运行态文档产出」总量、每个 Mode 卡片运行态行、按模板汇总及待处理文档（含 `remediation.fields` 字段诊断与 `/sprint` 完整台账入口）。

## 对象库下钻 Sprint 台账与可分享过滤（第五轮，2026-12-29）

- **Sprint 台账过滤栏**：`/sprint`「模式文档产出台账」新增模式/状态/处置/模板/Workstream/sprintId/Packet 过滤表单，过滤条件与页面 URL 同步（`docMode/docStatus/docAction/docTemplate/docWorkstream/docSprint/docPacket`），刷新或分享链接后保持同一视图；无匹配时仍保留过滤栏与清空入口。
- **Workstreams API 同参过滤**：`GET /api/tide/workstreams` 接受 `mode/status/action/template/workstream/sprintId/packetId`，只作用于返回的 `documentLedger`（Workstream 列表本身不变），与 `GET /api/tide/document-ledger` 同参同语义，避免页面另起一套过滤。
- **对象库直接下钻**：`#/objects` 的运行态区块为每个 Mode 卡片增加「在台账筛选」、每个模板汇总增加「下钻模板台账」、每条待处理文档增加「在 /sprint 定位」链接（携带 mode/status/action/sprintId/packetId），点击后落到 `/sprint` 已过滤的台账并保留 URL 可分享。

## 对象库 Workstream 汇总与待处理筛选（第六轮，2026-12-29）

- **紧凑台账补齐 `byWorkstream`**：`summarizeDocumentLedgerForObjects` 与 `GET /api/object-documents` 的 `runtimeDocuments` 新增 `byWorkstream`（workstreamId/workstreamName/mode/runs/packets + 全量 summary，不含 documents），对象库可直接按 Workstream 查看运行态文档产出。
- **`#/objects` 新增「按 Workstream 汇总」**：展示每个 Workstream 的已产出/必选缺失/校验异常/漂移/弃用/待处理统计，并可一键跳到 `/sprint` 已过滤台账（携带 `docWorkstream` 与 `docMode`）。
- **待处理文档本地筛选**：对象库「待处理文档」按处置动作（`fix_document`/`migrate_instance`/`produce_document` 等）与模式下拉筛选，显示总条数/已加载条数/当前筛选命中/前 12 条；当 `actionableTotal` 超过对象库加载上限（60 条）时提示到 `/sprint` 查看完整过滤结果。


## 模式文档真实实例与 pending 进度分类（第七轮，2026-12-29）

- **补齐 6 类零实例模板**：`objects/instances/` 新增 `tide-business-plan`（`doc-business-plan@1.0.0`，approved）、`tide-bdd-runtime-ledger`（`doc-bdd-scenarios@1.0.0`）、`tide-ddd-document-governance`（`doc-ddd-domain-model@1.0.0`）、`tide-discovery-document-gaps`（`doc-discovery-brief@1.0.0`）、`tide-spec-runtime-ledger`（`doc-spec-driven-spec@1.0.0`）、`tide-tdd-runtime-ledger`（`doc-tdd-test-plan@1.0.0`），对象库从 25→31 实例、6 类模板不再零实例；商业计划书与 Discovery 简报中的市场规模/财务数字明确标为 unknown/assumed，不伪造外部数据与历史回执。
- **pending 不再混为一类**：`summarizeDocuments` 新增 `pendingActive` / `pendingStalled` / `pendingByPacketStatus`（并入 `mergeSummary` 与对象库紧凑 `summary`）；`#/objects` 运行态摘要 Pill 显示「pending 进行中/停滞」，`/sprint` 台账摘要与模式行显示同样口径，文档行展示所属包 `packetStatus`，待处理卡片展示包状态。running/queued 包中的 pending 可随运行自然产出，failed/interrupted/no_changes 等停滞包遗留需恢复/重跑或关闭，不直接改写历史包文档。
- **验证**：`facet object-template validate --all --deep --repo .` → `OK templates=12 instances=31 modes=8 errors=0 warnings=1`（唯一 warning 为预期的历史夹具 `facet-capability-assembly@doc-architecture-spec@1.0.0`）；台账/对象库测试新增 pending 分类断言；规划仓 `objects/cli.mjs check` 同步为 `templates=12 instances=31 modes=8 errors=0 warnings=1`，README 计数修正为 test 28 / pipeline 34。

## 停滞包 pending 文档分流（第八轮，2026-12-29）

- **`recover_packet` 处置**：`lib/development-document-ledger.js` 为停滞包（failed/verify_failed/interrupted/blocked/no_changes 等）中 pending 文档生成 `remediation.action = "recover_packet"`，提示先恢复/重跑或关闭该包，不再伪造文档回执；queued/running 包的 pending 仍为 `complete_document`。
- **不再淹没文档待处理**：`summarizeDocuments` 的 `actionable` 与对象库 `summarizeDocumentLedgerForObjects` 的 `actionables/actionableTotal` 排除 `recover_packet`；`pendingStalled`、`pendingByPacketStatus`、`remediationCounts.recover_packet` 保留历史可见性，可按 `action=recover_packet` 过滤下钻。真实 invalid/missing 文档（`fix_document`/`produce_document`）与 active pending 仍保留在待处理列表。
- **验证**：台账 4 项测试通过（新增 recover_packet 分类、计数、过滤与对象库排除断言），40 项相关测试通过；3155 运行态验收时 1528 份文档中 197 份停滞 pending 标记为 `recover_packet` 并从文档待处理排除，`actionable` / `actionableTotal` 从 223 降为 25（20 invalid `fix_document` + 5 missing `produce_document`），历史遗留仍可在 `action=recover_packet` 下查看；实际数值随泵运行变化。

## 历史停滞包关闭与条件文档豁免（第九轮，2026-12-29）

- **`facet sprint close-packet`**：对独立 sprint 记录中已停滞的终态包（`failed`/`verify_failed`/`interrupted`/`blocked`/`no_changes`/`merge_conflict`/`needs_attention`）显式关闭为 `canceled`；只改停滞终态，拒绝 queued/running 等活跃包（`PACKET_NOT_CLOSEABLE`）。包上写 `closedFromStatus`/`canceledAt`/`canceledBy`/`cancelNote`/`cancelLog`，sprint 级追加 `packetCloseLog`；未解决文档（pending/invalid/missing/unverified/unknown）保留 `closedFromStatus`/`closedAt`/`closedBy`/`closeNote` 审计并标 `not_applicable`，**不伪造 present/approved 回执**。默认 dry-run，`--write` 才保存。
- **`facet sprint waive-document`**：仅允许豁免 `required=false` 的条件文档（如 `when=architecture_changed` 误命中），把 missing/invalid/pending 等未解决状态置 `not_applicable` 并写 `waivedFromStatus`/`waivedAt`/`waivedBy`/`waiveReason` 与包/sprint 级 `documentWaiverLog`；`required=true` 文档返回 `DOCUMENT_REQUIRED_NOT_WAIVABLE`，活跃包返回 `PACKET_ACTIVE`。默认 dry-run，`--write` 才保存。
- **3155 运行态清账**：使用上述两个 CLI 对 15 个历史 sprint 的 217 个停滞包执行关闭（failed 192 + verify_failed 19 + interrupted 5 + no_changes 1），并对 `sprint-20261229-114008` 的 5 个 integrated 收尾归档包（仅 openspec 归档、未改运行时代码，`architecture_changed` 系基线快进 diff 误命中）豁免缺失的 `architecture-impact`；台账从 25 条可处理（20 invalid change-summary + 5 missing architecture-impact）降为 0（total 1528 / present 548 / notApplicable 980 / requiredPresent 547 / requiredMissing 0）；历史审计保留在各包 `cancelLog`/`packetCloseLog`/`documentWaiverLog`。

## 取消关闭口径显式化与内置对象库同步（第十轮，2026-12-29）

- **取消包关闭不再隐含**：`tide-mode-document-ledger/1` summary 新增 `requiredClosedByCanceled`（`required=true` 且因 packet `canceled` 关闭为 `not_applicable` 的文档数）与 `notApplicableByPacketStatus`（按 packet 终态聚合的 `not_applicable` 文档数），并进入 `mergeSummary` 与对象库紧凑 `summary`；`GET /api/object-documents` counts 新增 `runtimeDocumentRequiredClosedByCanceled`。`#/objects` 运行态摘要与 `/sprint` 台账/模式行显示「取消包关闭必选」，与 `requiredMissing` 分开呈现，避免把取消关闭误读为全部文档已交付。
- **内置对象库与规划仓对齐**：删除 `objects/instances/facet-capability-assembly/` 旧 `@1.0.0` 架构实例，仅保留 `facet-capability-assembly-v11`（`doc-architecture-spec@1.1.0`）；内置对象库回到 30 实例、0 deprecated warning。测试同步断言旧版 ref 不再解析、实例数为 30。
- **静态覆盖口径**：10 类模板均至少有 1 个实例（项目级样例）；`documentCoverage` 的按领域覆盖只适用于 `domain` 作用域的 `solution-design`，其余模式的文档声明是 `packet` 作用域，不要求每领域各产一套；若未来要求领域级全套文档，需要另立模式文档契约，不能把当前样例覆盖当作领域覆盖。
