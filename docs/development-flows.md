# 内置开发流程模板（Tide Flow Templates）

三车道（deep / demo / fix）回答「目标怎么走」；内置流程模板回答「一个 change 用哪套执行拓扑、按什么顺序交给哪些岗位」。流程模板是版本化的纯数据声明，选择由任务事实确定性决定，不由 AI 临时组织。

查看当前内置模板：

```bash
tide flow list            # 列出全部内置流程（--dev 只看开发流程，--json 结构化）
tide flow show tide-simple  # 节点、角色、模式、门禁
tide flow summary         # 活跃 change 的流程分布（按 phase 分组 + 未知显式模板）
tide flow resolve <changeId> # 按 PG change 行算出它会选哪个流程及原因
```

## 可验证性红线（所有流程模板共用）

无论 `tide-full` / `tide-simple` / `tide-env-gated` / `tide-hotfix`，还是 FACET 实现会话与 fix 车道，**可验证性是第一原则：写测试代码的同时就要产出可被 Tide verify 消费的证据**。

- 动代码前先写清可观察验收判据（Given/When/Then、可复跑命令或可展示界面）。
- 新增/修改测试必须同步登记 `verification/verification.yaml` binding（`blueprint` / `story` / `scenario` / `tests`）；未绑定测试不进 Tide 验证链路，不算交付。
- 改用户可见界面（`web/src/**`、`facet/web/src/**`、`packages/core/src/shared/components/**`）必须补/改 `visual: true` Playwright 用例；CI 证据模式自动截图+录屏，缺一不通过。
- 跨进程/服务/存储/协议边界至少一条真实链路测试（真进程/真盘/真 IO/HTTP）；mock 只能补充，`evidenceMode: mock|mixed` 必须写 note，不得冒充 real。
- 提交前跑 `node scripts/check-verifiability.mjs --base origin/main --head HEAD`；CI PR 自动执行；临时豁免只能进 `verification/verifiability-waivers.json`（files/reason/owner/未来 expires）。
- 完成口径：CI 或 `scripts/tide-verification.mjs ingest` 生成 `verification/iterations/<id>/` 并同步到看板 `#/tide?view=evidence`；只过本地单测、只进 main 或只有口头结论都不算。`tide-hotfix`/fix 也不得跳过。

**存量项目 Tide 化**不是另一套流程，而是给已有项目补齐上述证据骨架：`tide-adopt` 技能 + `node scripts/tide-adopt.mjs audit|plan|bootstrap` 先审计定级（L0–L4）与缺口，再按迁移计划分批回补蓝图、绑定测试、CI/视觉证据与可验证性门禁；六面模型与六步法见 `docs/tide/adoption.md`。

## 内置流程一览

| 用途 | 推荐写法 `flow_template` | 模板 id（别名） | 节点链 | 何时用 |
| --- | --- | --- | --- | --- |
| 完整开发流程 | `tide-full` | `tide-standard`（`tide-full`、`full`，默认） | implement → review → verify → merge → closeout | 核心能力、跨模块、调度/合并闸门/判据/公开接口；不写 `flow_template` 时的默认 |
| 简易开发流程 | `tide-simple` | `tide-fast-fix`（`tide-simple`、`simple`） | implement → review-verify → merge → closeout | 中小改动、单点修复：审核+验证合并成一个 judge 节点，仍保留合并与收口 |
| 环境依赖流程 | `tide-env` 或 `tide-env-gated` | `tide-env-gated`（`tide-env`、`env-gated`） | implement → env-round → verify → merge → closeout | 验收依赖真机、集群、线上或外部环境证据；tasks 全部 `cls: env-gated` 时自动命中 |
| 快速修复流程 | `tide-hotfix` | `tide-quick`（`tide-hotfix`、`hotfix`、`quick`） | quick-implement → closeout | 极小范围快速修复（`tier: quick` 薄路径，单 implement 卡、无 merge 卡）；不要用于调度/合并/判据面 |
| 确定性收口 | 不选作开发流程 | `tide-closeout`（`closeout`） | closeout | 已 landed 的 change 由 `tide closeout --apply` 确定性归档，不开 LLM 会话 |
| 方向演进治理 | 不自动匹配，仅显式 `tide-direction` | `tide-direction`（`tide-direction-evolution`、`direction`，`kind: governance`） | direction-plan → direction-apply → direction-residue → direction-verify | 蓝图 story 退役/替代导致存量 change 批量失配：`tide align`、`tide direction plan/apply` 批量处置（keep/quarantine/superseded/cancelled），随后用 `tide direction residue list/plan/apply/history` 对残留 worktree 冻结或留档清理 |

> 快修（fix 车道）仍按 `docs/development-lanes.md` 处理：不立 change、直接修 + 定向测试 + 提交。`tide-hotfix` 是给已经立了 `tier: quick` change 的薄路径，不是快修车道的替代品。

## 方向残留清收（direction-residue）

方向处置（`tide direction apply`）回答「change 还做不做」；残留清收回答「已经冻结/废弃 change 的 worktree 和未提交代码怎么办」。两者分开，保证冻结不误删、清理可追溯：

```bash
tide direction residue list --json [--root <repo>] [--include-orphan-merged]   # 只读盘点 drive/lane worktree（disposition × liveness × dirty）
tide direction residue plan --out <plan.json> [--include-orphan-merged]        # 产出 tide-direction-residue-plan/v1
tide direction residue apply --from <plan.json> --dry-run
tide direction residue apply --from <plan.json>      # freeze 记事件；archive-remove 先快照+ref 再删 worktree
tide direction residue history [--change <id>] --json
```

裁决规则（`lib/direction-residue.js` 纯内核，确定性）：

- 只处理 Tide drive/lane 路径（`paas-tide(?:-pump)?-wt-drive-*-wt`、`paas-tide-drive-*-wt`、`~/.facet/worktrees/paas-tide/*`）；主树、临时 merge 树和未知路径一律 skip。
- 优先级：out_of_scope → worktree_locked → live_lane（PG active/running task claim 或 `ps`/`lsof` 活进程）→ inspect_failed → unknown_change（默认 skip；仅显式 `--include-orphan-merged` 且 HEAD 已并入主子树（`gitee/main`→`origin/main`→`main`，或 `TIDE_RESIDUE_MAIN_REF`）的孤儿树 → `archive-remove`/`orphan_merged`）→ `keep`=preserve → `quarantine`=freeze → `superseded`/`cancelled` 或 phase `archived`/`cancelled`/`landed`=`archive-remove` → 其余 active change 保留。
- merged-orphan 清理必须 plan 与 apply 都显式带 `--include-orphan-merged`；台账/快照/存档 ref 使用合成 `changeId=orphan:<slug>`，apply 仍重校验 fresh `mergedIntoMain`，不再 merged 或选项缺失时 fail-closed 跳过。
- `freeze` 只记台账，不移动/不删除文件；`archive-remove` 在 apply 时重新计算 fresh 库存并 fail-closed 校验，随后依次落盘快照（`tracked.patch` + `untracked/` + `status.txt` + `manifest.json`/`manifest.sha256`，默认 `~/.facet/data/direction-residue/`）、在 `refs/tide-residue/<changeId>/<ts>` 钉住 HEAD（分支不删）、再 `git worktree remove --force`。
- 所有 freeze/removed/skipped/failed 结果追加 PG `direction_residue_events`（`tide direction residue history` 可查），与 `direction-plan` 节点产物一起作为 `direction-residue-clean` 门禁证据。
- 计划过期、worktree 被锁定、出现活 lane、disposition 不再是终态时，apply 跳过并记录 skipped 事件，不静默删除。

## 怎么选（确定性优先级）

`flowSelectionFromChangeRow()` 按以下顺序裁决，AI 不参与模板选择：

1. **显式 `flow_template`**：可写 proposal frontmatter 或 `tasks.yaml` 顶层；支持模板 id 或别名，也支持 `id@version`。未知值 fail-closed（不派发、不静默回退），在 pull-plan / runner 报 `explicit-unknown`。
2. **`landed`**：已落地 change → `tide-closeout`（确定性收口）。
3. **`tier: quick`** → `tide-quick`。
4. **`review_verify: combined`** → `tide-fast-fix`（简易流程）。
5. **tasks 全部 `cls: env-gated`** → `tide-env-gated`。
6. 其余 → 默认 `tide-standard`（完整流程）。

`pull-plan` 的每个条目会带上 `flowId / flowVersion / flowNode / ownerRole / releaseCondition`，调度按同一裁决执行。

监控面同口径：`GET /api/tide/runtime` 的 `changes.flows` 与 `?view=summary` 的 `summary.flows` 由 `summarizeFlowSelections()` 生成（`counts` / `byPhase` / `explicit` / `unknown` / `unknownChanges`）；`pull-plan` 摘要带 `flows`（`counts` + 缺少 flowId 的条目数）。有未知显式模板时快照 issues 会带 `flow_template_unknown:<n>`，看板顶层显示流程 pill。

## Tide 自己开发怎么用

- **默认（不写）= 完整流程**：调度、合并闸门、判据、公开接口、跨模块能力切片都走 `tide-standard`，审核与验证分开取证。
- **中小改动/单点修复**：在 `proposal.md` frontmatter 写 `flow_template: tide-simple`（或在 `tasks.yaml` 顶层写 `review_verify: combined`），走简易流程；只有一个 `review-verify` judge 卡，仍要 merge 与 closeout。
- **依赖环境证据**：把 tasks 都标 `cls: env-gated`（自动命中），或显式写 `flow_template: tide-env-gated`。
- **极小快速修复且已立 change**：`flow_template: tide-hotfix` / `tier: quick`；不要用于调度、合并、判据、公开接口改动。
- **收口**：`tide closeout`（默认 dry-run）→ `tide closeout --apply`；只处理已 landed 且在 main 祖先链上的 change。
- **快速迭代 / 多 story 批量实现**：不等同于 change 的 flow_template——用开发模式插件 fast-sprint（`facet mode use fast-sprint --repo .` + `facet sprint plan/loop`，看 `/sprint` 看板），读 `tide-sprint` 技能；流程模板仍负责每个 change 的节点拓扑，两者按下表分工。

## 开发模式插件（与流程模板的分工，2026-12-28）

| 维度 | 内置流程模板 `flow_template` | 开发模式插件 `modes/<id>/mode.json` |
| --- | --- | --- |
| 回答 | 一个 change 用哪套执行拓扑（节点 / 角色 / 门禁） | 一批实时缺口如何规划成 sprint、如何分组、注入哪些材料、默认执行参数 |
| 输入 | 已立 change 的事实 + tasks | 实时蓝图故事 + 活跃 change 缺口（不读历史 changes 台账） |
| 选择 | `flowSelectionFromChangeRow()` 确定性选择 | 仓库默认 fast-sprint / `--mode <id|none>` / `facet mode use <id>` 写 `~/.facet/dispatch/dev-mode` |
| 产出 | 节点卡（implement/review/verify/merge/closeout） | `facet-sprint/1` 工作包（独立 worktree + 持久 ACP 会话）、`storyGroups`、`modeSnapshot` |
| 落地 | `tide admit` + steward 合并/归档 | 串行集成 `sprint/<id>/integration` + 集中批次验证（fast-sprint `execution.centralVerify`：整批基于最新远端 main 只跑一次 GitHub CI 并落证据 JSON）后才 `--auto-land` / `sprint land` 推远端 main |
| 可见面 | `tide flow list/show/resolve/summary`、`/api/tide/runtime` | `facet mode list/show/validate/use`、`facet sprint status`、`/sprint` 看板、`GET /api/tide/sprint` |
| 技能 | `tide-flow` + `tide-dispatch` / `tide-merge` | `tide-sprint`（`references/sprint-internals.md`） |

- **内置模式库**：`fast-sprint`（Scrum 敏捷交付）、`bdd`（Given/When/Then）、`spec-driven`（规格/契约）、`ddd`（领域建模/限界上下文）、`discovery`（探索取证与决策）、`tdd`（红→绿→重构）、`hybrid`（阶段级组合 Discovery→DDD→BDD→TDD→验证→DevOps）、`solution-design`（领域能力解决方案评审与迭代）。`materials[].stages` 可选声明材料仅在指定阶段注入（必须引用 `method.stages[].id`，空数组/未知阶段 fail-closed，未声明则通用；serial 阶段提示词只注入通用材料与当前阶段命中材料）；每个阶段可选声明 `method`、`practices` 与 `role`（引用 `method.roles[].id`），用于表达“同一模式内不同阶段采用不同方法与责任角色”；阶段角色会注入对应阶段提示词，并进入 `stageProgress` 与 `/sprint` 看板；串行模式会把已完成阶段交接（阶段摘要、commit、文档状态、阻断门禁）与当前阶段上次阻断上下文注入阶段提示词，`stageProgress` 同步投影 `marker/summary/commitSha/gateBlocking/detail`；可用 `facet sprint reopen --id <sprintId> --packet <pktId> --stage <stageId> [--by who] [--note text] [--force]` 将未集成包显式回退到串行某阶段：默认要求 worktree 干净，先 `git update-ref refs/facet/reopen/...` 保留旧提交再 `git reset --hard` 到该阶段前基线，旧阶段结果进入 `packet.stageHistory`，重置该阶段及之后的门禁/审批/文档状态并回到 queued，重跑提示词会注入回退原因；integrated/landed 包禁止回退；只读 API 为每个 packet 派生 `responsibility`（当前或阻断阶段 + 角色/职责），`packet_blocked`/`verify_failed`/`packet_failed`/`packet_ready`/`packet_integrated` 生命周期 A2A 通知 payload（`packet_ready` 在进入 `awaiting_integration` 时发送，`packet_integrated` 在手动或自动集成成功时发送并带 `integratedAt/integrationBranch/integrationHead`；后续 skipped 通知不覆盖已有非 skipped 通知）附带 `stage/stageTitle/stageRole/stageRoleTitle/stageResponsibility/blockingGates`；A2A 支持 `bindings.a2a.roleEndpoints` 按阶段责任角色路由（role id → http(s) URL，校验必须引用已声明角色）与 `bindings.a2a.ownerEndpoints` 按人工负责人路由（owner id 大小写不敏感、去空白、≤120 字符 → http(s) URL；命中 owner 端点优先于 role，再回退 `a2a.endpoint`/`FACET_A2A_ENDPOINT`/环境变量 channel 端点）；通知 payload 带 `owner/ownership`（assignee/assignedBy/assignedAt/action），通知结果记录 `routedBy(owner|role|binding|env:default|env:channel)/owner/roleId/endpoint`；通知投递对网络错误与 408/429/5xx 自动有界重试（`FACET_A2A_RETRY_ATTEMPTS` 默认 2、`FACET_A2A_RETRY_DELAY_MS` 默认 500ms 线性退避，4xx 不重试，记录 `transportAttempts`）；每次投递（含 skipped）追加 `packet.a2aLog`（最近 50 条，API 投影最近 20 条），并计入 `modeStats.a2a.retried`；最终失败进入 `packet.a2aOutbox`（`FACET_A2A_OUTBOX_MAX_ATTEMPTS` 默认 3、`FACET_A2A_OUTBOX_MAX_PER_CYCLE` 默认 5），由 `sprint run/loop` 自动补偿并在上限后标记 `dead`，也可用 `facet sprint notify --id <sprintId> --packet <pktId> --event <event>` 或本地 `POST /api/tide/sprint/notify`（看板补发按钮）手工补发并留痕；成功响应支持 `tide-a2a-receipt/1` 结构化回执（写入 `a2aLog.receipt`，统计计入 `modeStats.a2a.receipts`）。全部共用 Sprint 内核；自定义模式可声明 `extends: <baseId>`（或 `facet mode init <id> --from <base>` 生成最小 manifest）继承基础模式：`planning`/`execution`/`prompt` 合并，`materials`/`documents`/`method.stages|gates|roles` 按 id 覆盖或追加、`bindings` 递归合并；快照记录 `extends`/`lineage`（最长深度 8，环/自继承/缺基础 fail-closed），并显示在提示词、`modePlugin`/API 与 `/sprint` 看板。`fast-sprint` 默认 `sources=["blueprints","changes"]`、18 并发、自动集成+自动落 `gitee`、`delivery-contract`/`story-sprint-guide` 材料、`scrum` 四阶段、`acceptance`/`delivery-docs`/`integration` 三门禁与 fd-memory/A2A 绑定。
- **文档执行**：`documents` 每项可声明输出 `path`（支持占位符，禁止绝对路径/`..`）与 `format: "file"|"object"`；内置八种模式（`fast-sprint` 与 `bdd` / `ddd` / `discovery` / `spec-driven` / `tdd` / `hybrid` / `solution-design`）的文档均已切换为 `format=object`（路径为对象实例目录）：除共享的 `doc-change-summary` 外，五个方法各自固定专用模板 `doc-bdd-scenarios` / `doc-ddd-domain-model` / `doc-discovery-brief` / `doc-spec-driven-spec` / `doc-tdd-test-plan`（`hybrid` 复用全部五个模板并全部必选；`solution-design` 固定 `doc-capability-solution` 模板并绑定 `objects/instances/{domain}-solution`）；packet 启动时 Tide 初始化 `instance.json` draft 骨架，完成后由 object-template 引擎校验模板 pin、blocks schema、占位符、refs 与 `review/approved` 状态，缺失或 `invalid` 即 `verify_failed` 并阻断集成；`file` 文档仍校验存在且非空。模式校验会核对 pin 与 `objects/registry/index.json` 的 id/version/digest/弃用状态，FACET 不渲染模板。
- **对象模板作者面**：公司可基于同一 `object-template/1` 引擎自定义文档模板：`facet object-template init <id> [--version 1.0.0] [--title ...] [--repo .]` 在 `objects/templates/<id>/<version>/` 生成 `template.json` + `blocks.schema.json` + `prompt.md` 脚手架；编辑后用 `facet object-template validate <packageDir|id@version>` 或 `validate --all`（默认模板完整性，`--deep` 追加 instances/modes）校验，`publish <packageDir>` 写入 `objects/registry/index.json`（同版本同内容幂等，同版本不同内容拒绝，发布后不可变），`list`/`show <id@version>`/`diff <old> <new>`/`replace <old> <new>` 查看版本与标记 `deprecated`/`replacedBy`。对象库根解析顺序为 `--root` > `<--repo>/objects` > `--runtime` > `FACET_OBJECTS_ROOT` > `<DATA_ROOT>/objects`（已有 registry 时）> `<cwd>/objects`；`--runtime` 直接选中用户级运行态 overlay（`DATA_ROOT` 解析与 `facet/index.js` 一致：`FACET_DATA_ROOT` > `DATA_ROOT` > `PLATFORM_DATA_DIR/facet` > `./data`），首次 `publish --runtime` 会先把当前 release 内置 `objects/` 种子拷贝进 overlay 再发布，避免自定义模板遮蔽内置 11 个模板。模板包随仓库 Git 管理、可追溯、可迭代（升级需提升版本）。在 `facet mode init` / `modes/<id>/mode.json` 的 `documents[]` 中按 `show` 返回的 `digest` 固定 `{template:{id,version,digest}, format:"object"}` 后，`facet mode validate` 会校验 pin 与弃用状态，packet 会通过同一对象库初始化并校验实例。
- **条件文档与领域方案闭环**：模式文档可声明 `when` 条件（如 `architecture_changed`），packet/candidate 的显式 `conditions` 与从 `changedFiles` 确定性推导的架构路径条件（`docs/adr/`、`docs/architecture*`、`modes/`、`objects/modes/`、`objects/templates/`、`packs/architecture-artifacts/`、`schemas/` 及核心 `lib/development-*`/`lib/facet-sprint.js`/`facet/cli/sprint-commands.mjs`）统一由 `lib/development-conditions.js` 合并后再评估门禁；`solution-design` 模式（review 阶段、`objects/instances/{domain}-solution`、固定 `doc-capability-solution@1.1.0` digest）与 `scripts/domain-docs-patrol.mjs`（确定性巡检，无模型调用；`--enqueue` 只给缺口领域生成 `domain-docs-<domain>` 活跃 change）构成领域方案文档自迭代闭环，详见 `docs/domain-solution-iteration.md`。
- **门禁执行**：`gates[].check` 支持 `result-done` / `documents-required` / `documents-stage` / `verify-command` / `integration-verify`（`documents-stage` 只检查绑定到该门禁阶段的必选文档并归因阻断阶段，hybrid 五个阶段文档门禁即用它），auto gate 也可带 shell `command`；packet 完成时写 `gateResults` 与 `documentResults`，串行集成后回写 integration gate；required 的 manual/judge gate 未批准会阻断，可用 `facet sprint approve --id <sprintId> --packet <pktId> --gate <gateId> [--by who] [--note text] [--revoke]` 审批/撤销并写入 `gateApprovals`/`gateApprovalLog`，通过后包从 `verify_failed` 回到 `awaiting_integration`；`integrate` 会跳过仍有非 integration 阻断门禁的包，已集成/落地包审批冻结；本地 `/sprint` 看板详情可直接批准/撤销 manual/judge 门禁并查看审批记录（`POST /api/tide/sprint/approve`，仅本地 loopback 无登录姿态注册、同源校验；托管模式只读不挂写路由）。每个 packet 还可记录人工责任 `ownership`（assignee/assignedBy/assignedAt/action/note）与 append-only `ownershipLog`（at/action/from/to/by/note）：用 `facet sprint owner --id <sprintId> --packet <pktId> --action <claim|assign|takeover|release> [--to who] [--by who] [--note text]` 或看板详情/`POST /api/tide/sprint/ownership` 认领、转交、接管（必须填写理由，原负责人保留在 from）、释放；已存在 owner 时他人 claim 返回 `OWNERSHIP_CONFLICT`，integrated/landed/no_changes 冻结，托管模式 `capabilities.ownership=false` 且不挂写路由。`verify-command` 未配置时显式 `skipped`。judge 门禁可在 `method.gates[].judge` 声明外部 `command` 或模型 `harness`（互斥，另可带 `rubric`/`timeoutMs`/`auto`），用 `facet sprint judge --id <sprintId> --packet <pktId> --gate <gateId> [--command '...' | --harness doubao] [--rubric text] [--dir dir]` 自动评审：command 在 packet 工作树运行，通过 stdin/env `TIDE_JUDGE_CONTEXT` 接收 `tide-judge-context/1`；harness 走 `facet chat --json`；评审器必须返回严格 JSON 裁决（`{approved:boolean|decision:"approve"|"reject", summary?, score?, findings?}`），命令非零、超时、输出无合法裁决一律 fail-closed 且不改审批状态；成功裁决写入 `packet.gateJudgeRuns` 并经同一 `decideSprintGate` 写 `gateApprovals`/`gateApprovalLog` 与 `gateResult.judge` 元数据，批准最后一个阻断门禁后回到 `awaiting_integration`。内置 `hybrid` 的 `method-review` 默认声明 `harness: "doubao"`、评审 rubric 与 `auto: true`，人工批准仍可用；`judge.auto: true` 时 `sprint run/loop` 在门禁评估处异步自动执行 judge（不阻塞 worker 事件循环），裁决写入带 `auto: true` 的 `gateJudgeRuns` 并走同一审批内核，拒绝/失败停在 `verify_failed`，可用 `FACET_SPRINT_AUTO_JUDGE=0` 关闭。`method.stageExecution` 可选 `single`（默认，一轮会话跑完）或 `serial`（按阶段断点串行执行：每个阶段一个 ACP 轮次并单独提交，只评估当前阶段门禁，写入 `packet.stageIndex` 与 `packet.stageResults`；中间阶段被 required manual/judge 或文档门禁阻断时包停在该阶段并保留 worktree/session，审批通过后回到 `queued`，下一轮 `sprint run/loop` 预检阶段结果并跳过已完成阶段，直接进入下一阶段；serial 未完成包会跳过 cleanup/磁盘回收/集成，末阶段通过全量门禁后才进入 `awaiting_integration`）。内置 `hybrid` 已声明 `stageExecution: "serial"`。
- **选择面**：`facet mode recommend --goal "..." --repo .` 返回排序建议（默认结合历史 sprint 效果：完成率在 `finished>=3` 时映射为 `[-2,2]` 分，reason 显示历史完成率；候选 `history.stages` 附带阶段级证据，reason 追加“阶段证据 N 阶段，最低 <stage> 通过 X%（passed/resolved），阻断 Y%，均耗 Zs，高频阻断 gate×count”（阶段证据只解释不改分，`--no-history` 关闭；候选 `history.a2a` 附带 A2A 投递健康，reason 追加“A2A 投递 delivered/决定数（百分比），失败 X，跳过 Y，高频失败 event×count”）；`facet mode stats` 与 `GET /api/tide/sprint` 的 `modeStats` 给出按模式汇总的完成率/重试率/耗时/文档问题/门禁失败、A2A 投递统计 `a2a`（attempts/delivered/failed/skipped/deliveryRate/events/topFailures，从 packet.a2aLog 聚合）与阶段级 `stages` 效果（按 `stageResults` + `stageHistory` 聚合 attempts/passed/blocked/failed/resolved/passRate/blockRate/failRate/avgDurationSec 与 topGateBlocking，阶段标题/方法/角色取自 method.stages；无 `mode` 字段的旧 `facet-sprint/1` 历史记录自动归入 `fast-sprint`，不再落 `unknown` 桶）；`facet sprint plan --mode recommend --goal "..."` / `--mode auto` 直接按目标选模式（支持 `--sprint-dir`/`--no-history`）；`facet mode validate --repo .` → `facet mode use <id> --repo .` 写 active；`--mode none` 或未知模式 fail-closed。；`--strategy balanced|reliability|speed` 可切换推荐策略（reliability 结合完成率/A2A 送达率/关注率，speed 结合完成率/平均耗时，在 ±5 内加 `strategyScore` 并在 reason 标注；默认 balanced）；`facet mode export <id> --out file` / `facet mode import <bundle> [--id newId] [--force]` 通过 `tide-development-mode-bundle/1` 分享包导出/导入模式目录与材料（安全路径校验、覆盖备份与失败回滚）
- **扩展能力（2026-12-29）**：`bindings.abilities` 把 Facet pack/skill 能力装配绑定到计划包（skills-only 会在全部仓库 pack manifest 中解析；计划期检查可用/缺失并注入提示词和环境变量）；`facet mode experiment` 支持跨 Sprint 模式对照实验与护栏自动回退，`start --activate` 或 `facet mode use auto` 让 active 选择器为 `auto`，supervisor 向 `sprint loop --mode auto` 原样传递，按运行中实验或推荐器自动选模式；`facet sprint stage-override`/`POST /api/tide/sprint/stage-override` 支持单包阶段级 method/role/practices/exitCriteria 覆盖并审计（不改模式快照、不绕过门禁，CLI 返回派生后的 `stageProgress`/`responsibility`）；`facet mode market publish/list/install/check/update` 支持带 sha256 与 Ed25519 签名校验、semver、模式和对象模板依赖解析的模式仓库分发与升级。
- **开发哲学与模式选择**：`docs/tide/development-philosophy.md` 给出经典方法到 Tide 原语（模式/阶段方法/门禁/角色/对象文档/记忆/A2A/能力装配）的映射、内置八模式选择矩阵与决策树、实验 verdict/report/apply、看板阶段覆盖和 `facet mode validate --strict-abilities` 能力检查；8 个内置模式已声明默认 `bindings.abilities`。
- **边界**：开发模式插件共用 Sprint 内核，不按模式分叉内核；已开始 sprint 的 `modeSnapshot` 固定不手改；method 的阶段/门禁/角色/绑定是共享内核上的可执行策略，不引入第二套调度器；judge 门禁已支持 `judge.command` 外部评审器与 `judge.harness` 本地 ACP 模型评审（`facet sprint judge`，裁决审计写入 `gateJudgeRuns`/`gateApprovals`，无效输出 fail-closed），人工仍可通过 `sprint approve` 或看板覆盖裁决，但 Sprint 内核不内置模型供应商 SDK；documents 在 FACET 内做声明、模板 pin 校验、对象实例调度与校验，不内置模板渲染；fast-sprint 不走 `tide admit`/steward 合并，也不替代 deep 的目标契约/战役。详见 `docs/tide/fast-sprint.md` 与 `docs/development-lanes.md` §十一。

- **快捷开发批次集中验证（2026-12-30）**：`modes/fast-sprint/mode.json` 默认配置 `execution.centralVerify`；包合并进集成分支只做冲突检查并置 integration 门禁 `pending`，累计整批（默认每 6 个未落地包或 run 收尾）在最新远端 main 的 landing 树只跑一次集中验证（默认 `scripts/tide-sprint-central-verify.mjs` 经 GitHub Actions `tide-sprint-verify.yml` 专用闸预览分支取证），成功先把 `tide-sprint-central-verification-record/1` 证据 JSON 提交到 `docs/tide/sprints/<sprintId>/central-verification-<batchId>.json` 再推 main；失败/超时 main 不动、记录 `integration.verifications` 与 `lastLandError` 并阻断本批，无本地绿色回退。未配置 `centralVerify` 的旧模式保持包级 `--verify-command`；细节见 `docs/tide/fast-sprint.md`「批次集中验证」。

## 示例：proposal.md frontmatter 显式选简易流程

```yaml
---
stories: [us-tide-example]
lane: deep
flow_template: tide-simple
---
```

若同时在 `tasks.yaml` 顶层写 `flow_template: ...`，它优先于 proposal frontmatter；两者都写入 `changes.acceptance.meta.flow_template`，由同一裁决点读取。

## 边界与当前限制

- 模板目前编排节点、默认角色、执行模式与门禁；任务状态事实口径不变（`lib/task-state.js`），模板不替代任务状态。
- `tide-quick` 拓扑只有 `quick-implement → closeout`（无 merge 节点），仅适用于确实不用合并闸门的极薄路径；常规开发优先完整/简易流程。
- `flow_template` 未知时一律 fail-closed，不派发也不降级回默认。
