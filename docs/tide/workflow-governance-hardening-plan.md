# Tide 流程制度硬约束与模板化契约实施计划

状态：待评审（本轮只规划，未改动仓库代码；运行态已暂停 `tide-self-delivery-v1` 并取消当前 Run，避免继续自动落地）

## 1. 目标与边界

把 Tide 的流程正确性从「提示词软约束 + Agent 自报状态」升级为「运行时硬约束 + 模板化可调策略」：

- **硬边界不可关闭**：状态迁移由运行时裁决；推进必须绑定可验证证据；worktree 必须有租约并强制回收；合并与发布必须分离；批次 CI 通过后才能发布。
- **内部保持开放**：阶段内 LLM 仍自由选择分析路径、实现方式、工具与试探方案；不限制创造性，不要求固定输出文本。
- **流程模板化**：每种 mode 声明一个流程模板和少量参数；用户可调整阶段门禁、验证档位、审批策略、恢复策略等，但不能绕过硬边界。
- **可验证、可迁移、可迭代**：模板版本化、快照固定、结构校验；旧记录与旧 mode 平滑兼容。

## 2. 当前问题基线

现状（已在本次 Workstream 中实证）：

1. `facet/cli/sprint-commands.mjs` 的阶段循环把 `SPRINT_RESULT: DONE` 作为硬条件，缺失即 `verify_failed`；这是自然语言软契约。
2. `runLoop` / `runRun` 对每个包执行 `autoIntegrate`，并在 `integrated` 后 `requestAutoLand`；supervisor 对 Workstream 固定传 `--auto-land`，单个 story 可直接推远端 main（pkt-004 已自动 land 到 gitee）。
3. `integrateTargetPackets` 对每个包分别在包 worktree 与 integration worktree 执行完整 `verifyCommand`；没有统一批次 CI 证据，也没有独立 release 动作。
4. `autoRecover` 会重置整个包重跑；`workstream recover/retry` 对已通过阶段复用不够彻底。
5. worktree 创建在 `ensureWorktreeAsync` 等路径中分散处理，清理依赖 `worktreeCleanupPending` 和进程存活；没有统一租约台账和孤儿对账。
6. mode manifest 只有阶段/门禁/文档/执行参数，没有状态机、资源生命周期、批次验证与发布策略的声明式契约。

## 3. 架构设计

### 3.1 三层模型

| 层 | 内容 | 可调性 |
|---|---|---|
| 核心不变量 | 运行时拥有状态迁移；证据驱动推进；worktree 租约/回收；批次 CI 证据；独立发布门；阶段级恢复；审计日志 | 不可关闭，代码硬校验 |
| 流程模板 | 工作单元类型、阶段链、门禁组合、验证档位、审批模式、恢复粒度、worktree 配额 | 用户可配置，模板继承 + 覆盖 |
| 执行自由 | 阶段内实现方案、文件选择、探索路径、工具使用、局部重构 | LLM 自主 |

### 3.2 流程模板（`workflow-templates/`）

新增独立目录 `workflow-templates/<id>@<version>.json`，避免和 `modes/<id>/mode.json` 扫描混淆：

- `workflow-templates/schema.json`：模板 schema `tide-workflow-template/1`
- `workflow-templates/batch-ci-release@1.json`：批量包 → 集成分支 → 批次 CI → 发布审批
- `workflow-templates/item-ci-release@1.json`：单工作项 mode（tdd/bdd/scope-stream 等）同样走 CI + 发布门
- `workflow-templates/exploration@1.json`：探索轮，允许无代码交付但必须产出结构化探索证据

模板只声明**允许范围与参数默认值**，不包含可执行脚本；自定义检查仍走白名单 check 类型或用户声明的命令 gate。

示例（概念草案）：

```json
{
  "schema": "tide-workflow-template/1",
  "id": "batch-ci-release",
  "version": 1,
  "invariants": ["runtime-owned-state", "evidence-transition", "worktree-lease", "batch-ci-before-release", "explicit-release"],
  "defaults": {
    "stateMachine": "packet-lifecycle@1",
    "verification": { "perPacket": "targeted", "batch": "required", "ciProvider": "github-actions" },
    "release": { "mode": "manual", "requiresBatchCi": true, "requiresApproval": true },
    "worktree": { "leaseRequired": true, "cleanupOnTerminal": true, "orphanSweep": true, "maxPerRun": 18 },
    "recovery": { "granularity": "stage", "reusePassedStages": true, "resetPacketOnFailure": false }
  }
}
```

Mode manifest 新增 `governance` 段：

```json
"governance": {
  "template": "batch-ci-release@1",
  "params": {
    "verification": { "perPacket": "targeted" },
    "release": { "mode": "manual", "approverRoles": ["maintainer"] },
    "worktree": { "maxPerRun": 18 }
  }
}
```

- `validateDevModeManifest()` 解析模板、合并默认值、校验参数；不允许模板覆盖核心不变量；
- snapshot 保存 `governance` 解析后的完整结果与模板摘要；后续修改模板不改变已开始 Run 的快照；
- 现有 8 个 mode manifest 统一补充 `governance` 声明，分别选择模板并保留各自阶段/门禁/文档差异。

### 3.3 运行时状态机（新模块 `lib/tide-workflow-state.js`）

明确定义两类状态及允许迁移：

- Stage 状态：`pending → running → passed | failed | blocked`
- Packet 状态：`queued | running | verify_failed | blocked | awaiting_integration | integrated | ci_failed | ci_passed | awaiting_release | released | landed | no_changes | merge_conflict | canceled`

核心规则：

1. 所有状态写入经 `assertStageTransition` / `assertPacketTransition`，非法迁移抛结构化错误（如 `WORKFLOW_INVALID_TRANSITION`）。
2. 每次迁移写 `stateLog` 条目：`{at, from, to, actor, reason, evidence}`；`evidence` 必须是可核验引用（commitSha、documentResults 摘要、gateResult id、CI run id、release 审批记录）。
3. `transition` 前检查前置证据：
   - `passed`：阶段门禁全部通过，且阶段产物已提交；
   - `awaiting_integration`：所有阶段 `passed`、必选文档 `present/invalid=0`、非集成门禁通过、`commitSha` 存在；
   - `integrated`：合并至 integration 分支成功（记录 integration head）；
   - `ci_passed`：批次 CI 证据绑定当前 integration head；
   - `released`：存在批准记录且 CI 证据匹配同一 SHA；
   - `landed`：远端 main 推送成功并记录 `landedSha`。
4. `SPRINT_RESULT: DONE` 降级为 advisory 摘要：不再决定阶段是否通过；`SPRINT_RESULT: BLOCKED` 仍作为显式阻塞信号被尊重；阶段完成由运行时根据提交、文档校验、门禁执行结果判定。
5. `lib/development-gates.js` 的 `result-done` 改为证据判定（所有阶段 passed + 有改动提交 + 无阻塞门禁/错误），不再只看 `packet.resultMarker`。

### 3.4 Worktree 租约与生命周期（新模块 `lib/tide-worktree-lease.js`）

统一管理所有包 worktree、integration worktree、landing worktree：

- 台账位置：`<dispatch>/worktrees/leases.json`（原子写 + 文件锁），每条记录：
  `leaseId / repo / worktree / branch / runId / workstreamId / packetId / kind / ownerPid / state / createdAt / terminalAt`
- API：`acquireLease`、`renewLease`、`releaseLease`、`markTerminal`、`sweepOrphans`、`listLeases`、`quotaForRun`。
- 接入点：
  - `ensureWorktreeAsync` 创建前 acquire，失败不创建；
  - `removeWorktreeAsync` 完成后 release；
  - packet 终态（`integrated/landed/no_changes/canceled/failed/blocked` 且分支已保留或无需保留）markTerminal 并触发清理；
  - Run cancel / workstream 取消 / runner 启动时跑 `sweepOrphans`：ownerPid 不存活或 Run 终态且无 pending 任务的租约，经 `preserve`/分支保留检查后回收；
  - 配额：单 Run worktree 数量 ≤ `governance.worktree.maxPerRun`（默认取全局槽位配置），超限 fail-closed。
- 兼容：既有无租约的旧 worktree 由 sweep 以「adopt/legacy」处理，不误删仍被活跃 Run/进程使用的目录。

### 3.5 批次 CI 与独立发布（`facet/cli/sprint-commands.mjs` + 新 `lib/tide-ci-release.js`）

流程改为：

```text
packet 实现/自测 → awaiting_integration
  → 串行合并到 integration 分支（只做 diff check / 冲突处理，不逐包跑全量验证）
  → 集成批次 CI（GitHub Actions 或本地 CI 命令）记录证据
  → ci_passed / ci_failed
  → 人工/策略显式 release 审批
  → landed main
```

具体改动：

1. **取消每包自动落地**：
   - `scripts/tide-sprint-supervisor.mjs` 不再给 Workstream runner 固定传 `--auto-land`；
   - `runLoop` / `runRun` 在 `autoIntegrate` 后不调用 `requestAutoLand`；
   - `modes/*/mode.json` 的 `execution.autoLand` 默认改为 `false` 或仅在 `governance.release.mode === "policy"` 且满足硬条件时由 release 动作调用，绝不单包 land。
2. **包级验证改为局部验证**：
   - `verifyCommand` 语义保留为**批次 CI 命令**；
   - 新增 `packetVerifyCommand`（可选）用于包内定向验证；`verification.perPacket = "targeted"` 时只跑它，不再每个包重复跑全量套件；
   - 包 `land` 阶段的 `integration-verify` 不再逐包执行全量 `verifyCommand`，批次 CI 统一在 integration head 执行一次。
3. **CI 证据对象**：`sprint.ciRuns[]`：
   ```json
   {
     "id": "ci-<sha>-<n>",
     "provider": "github-actions|local",
     "sha": "<integration head>",
     "status": "passed|failed|running",
     "runUrl": "https://...",
     "workflow": "ci.yml",
     "command": "...",
     "exitCode": 0,
     "startedAt": 0,
     "finishedAt": 0,
     "artifactDigests": ["sha256:..."],
     "logDigest": "sha256:..."
   }
   ```
   证据必须绑定精确 `sha`；integration head 前进后旧 CI 记录不再有效。
4. **新命令**：
   - `facet sprint ci --id <sprintId> [--provider github-actions|local] [--workflow ci.yml] [--command "..."] [--wait]`：触发/等待批次 CI 并写回 `ciRuns`；
   - `facet sprint release --id <sprintId> --ci-run <id> --by <who> --note "..."`：校验 CI 绿色且 SHA 匹配当前 integration head、无未解决失败候选、审批策略满足；写入 `sprint.release` 后调用 `landIntegration` 推送 main；`--dry-run` 先输出可发布差异与风险；
   - `facet sprint land` 不再允许绕过 release：缺少 `sprint.release`/CI 证据时返回 `RELEASE_GATE_REQUIRED`；内部仅由 `release` 调用。
5. **GitHub Actions 集成**：通过 `gh workflow run` / `gh run watch`（或环境变量注入的 CI provider adapter）触发并采集 run ID/URL/结论/artifact metadata；本地 CI 仅用于无远端凭据时开发自测，但默认 release policy 要求 `github-actions` 证据；测试环境可用 mock adapter。

### 3.6 阶段级恢复

- `workstream` 自动恢复/`recover`/`retry` 不再重置整包：
  - 保留 `stageResults` 中 `status=passed` 阶段及其 `commitSha`；
  - 从第一个未通过/未完成阶段恢复，`stageIndex` 不倒退到 0；
  - 仅在当前阶段重建会话/worktree（必要时基于上次提交）；
  - 记录 `recoveryLog`：`{scope:"stage", stage, reusedStages:[...], reason}`。
- 失败分类：
  - `deterministic`（缺必选文档、测试断言失败）：只重跑当前阶段，不自动整包重置；
  - `transient`（进程中断、配额、超时）：当前阶段原地续跑；
  - `systemic`（连续 ACP/环境故障）：暂停并提示，不批量清空其他包进度。
- `autoRecover` 默认只恢复失败阶段；`workstream recover --reset` 作为显式选项才允许整包重置。

### 3.7 模式契约校验与用户可调

- `lib/workflow-templates.js`：加载模板、解析继承/覆盖、校验：
  - 状态机覆盖所有阶段且终态不可逆；
  - 每个 gate 使用已注册 check 或显式 command；
  - 不满足 `batchCI`/`releaseApproval` 的模板校验失败（除非模板是只读探索模板且不允许 land）；
  - worktree/recovery 参数合法。
- `facet mode validate` / `facet mode explain` 输出解析后的 governance、模板来源、可调参数、硬不变量清单；`facet mode init --from <base>` 生成带模板引用的最小 manifest。
- 用户调节方式：
  - 选模板（`governance.template`）；
  - 调安全参数（门禁 manual/auto、verify 命令、审批要求、配额、恢复策略）；
  - 新增自定义 mode 通过 `extends` + `governance.params`；
  - 不允许 Agent 在运行时改模板或关闭不变量，只能提交模板变更由用户审阅。
- LLM 边界：提示词保留实现自由，只要求输出简洁摘要与 `BLOCKED` 信号（可选）；不再要求靠固定结尾标记决定流程。

### 3.8 Mode 流程可理解性与 Default Mode

Tide 的 mode 不只是执行配置，也是人和智能体选择工作方式的产品界面。每种 mode 必须有**单一事实来源生成的流程说明书**，避免 manifest、文档、提示词、页面各自漂移。

**统一流程说明书（Mode Playbook）**：复用并扩展现有 `lib/development-mode-explain.js`、`facet mode explain/compare/recommend`、mode catalog API 与 `/sprint` mode 卡，从 mode manifest + governance 模板 + 阶段门禁生成人类可读版与机器可读版：

- 机器可读：扩展现有 `explainDevMode()` 输出（`tide-development-mode-explain/1`）增加 `playbook`、`governance`、`default`、`diffFromDefault`：适用问题、不适用场景、输入前提、阶段列表（每阶段目的/门禁/证据/产出文档）、验证档位、CI/发布路径、worktree 与恢复策略、默认并发/槽位、示例任务、CLI 调用方式。`explainDevMode` 仍是唯一生成入口，避免新模块重复。
- 人类可读：`docs/tide/modes/<id>.md` 从同一 explain 输出生成（`scripts/generate-mode-docs.mjs`），并由 `scripts/check-mode-docs.mjs` 在 CI 校验无漂移，统一固定小节：
  1. 这个 mode 解决什么问题 / 什么时候不要用
  2. 输入与前置文档核对
  3. 端到端流程图与阶段表（阶段 → 门禁 → 证据 → 产出）
  4. 批次集成、CI 与发布路径
  5. 失败、阻塞与阶段级恢复
  6. worktree/并发/成本特征
  7. 选用示例与命令
- `facet mode list --verbose`（并同步到 mode catalog API 和 `/sprint` mode 卡）展示一句话定位、关键门槛、是否默认、适合任务类型；`compareDevModeExplanations` 增加「与 default 的关键差异」对比段。
- `facet mode recommend` 复用现有 `recommendDevModes`，输入问题目标/策略/history，并可返回各推荐模式的 playbook 摘要与选择理由；人和 Agent 看到同一套决策依据。
- `tide-sprint` skill 中增加「如何选择 mode」决策表与 default mode 优先建议，Agent 在开新迭代前先读 playbook/explain 再决定 mode。

**Default Mode（默认模式）**

- 设置 `fast-sprint`（快捷开发/Sprint 批量模式）为默认 mode：manifest 加 `default: true`；解析顺序为「CLI/Workstream 显式 `--mode` → `facet mode use` 的 active mode/auto → manifest default」，创建记录写明解析来源；`facet mode use none` 时回退到 default。
- 把 default mode 打磨为「开箱即用的推荐流程」，不是简单别名：
  - **前置文档核对**：执行前强制检查正式蓝图/故事、迭代包材料、文档台账与引用完整性；缺必选文档或蓝图未对齐在进入实现前 fail-closed，并输出明确补齐清单，而不是让实现阶段边做边猜。
  - **流程完整**：范围与文档核对 → 拆包/计划 → 并行实现（包内局部验证）→ 集成分支 → 批次 CI → 显式 release；默认不自动 land，并同步更新 `fast-sprint` 的 description/land 口径（不再写「自动落地 main」）。
  - **硬约束默认全开**：18 槽并发（按统一配置读取）、worktree 租约与终态回收、阶段级恢复、状态与证据由运行时裁决、CI/release 门。
  - **低决策成本**：合理的默认门禁与恢复策略，用户只调必要参数；其余 mode 明确定位为专用变体，并说明与 default 的差异。
- Default mode 的 playbook 作为模板基准，其他 mode 的流程说明书需标出「与 default 的关键差异」，便于比较选择。

## 4. 实施阶段与文件清单

### Phase 0：运行态冻结（已完成，记录在案）
- `tide-self-delivery-v1` 已 pause；旧 Run `run-tide-self-delivery-v1-20261230-004636-1` 已 cancel；pkt-004 已自动 land 的事实保留审计，不再发生新增自动 land。

### Phase 1：基础模块与单测
- 新增 `lib/workflow-templates.js`、`lib/tide-workflow-state.js`、`lib/tide-worktree-lease.js`、`lib/tide-ci-release.js`
- 新增 `workflow-templates/*.json`（schema + 3 个模板）
- 新增测试：`test/workflow-templates.test.mjs`、`test/tide-workflow-state.test.mjs`、`test/tide-worktree-lease.test.mjs`、`test/tide-ci-release.test.mjs`

### Phase 2：运行时接入
- 修改 `facet/cli/sprint-commands.mjs`：
  - 阶段循环状态迁移改为运行时裁决；`SPRINT_RESULT` 不再硬门槛
  - worktree 创建/清理接入租约
  - `runLoop/runRun` 取消自动 land；每包验证改局部；集成只合并
  - recovery 改为阶段级幂等
- 修改 `lib/development-gates.js`：`result-done` 证据化；新增 check 注册白名单入口
- 修改 `scripts/tide-sprint-supervisor.mjs`：移除固定 `--auto-land`；启动时 sweep orphan worktree leases
- 修改 `facet/cli/facet.js`、`facet/cli/sprint-commands.mjs` 命令表：新增 `sprint ci`、`sprint release`；`sprint land` 记录门禁拒绝
- 扩展 `lib/facet-sprint.js` 记录的 CI/release/stateLog 字段与兼容归一化

### Phase 3：模式模板迁移、流程说明书与 Default Mode
- 修改 `lib/development-modes.js`：新增 `governance` 解析/校验，写入 snapshot 与 digest；增加 `default` 标记与默认解析（显式 → active/auto → default）
- 扩展 `lib/development-mode-explain.js`（`explainDevMode`/`compareDevModeExplanations`）与 `lib/development-mode-recommend.js` 输出 `playbook`、`governance`、default 标记、与 default 差异与选择理由；修改 `facet/cli/mode-commands.mjs` 的 `list/explain/compare/recommend` 展示
- 新增 `scripts/generate-mode-docs.mjs`、`scripts/check-mode-docs.mjs` + 测试 `test/development-mode-playbook.test.mjs`：同一 explain 输出生成人类文档并校验与 manifest 无漂移
- 打磨默认 mode（`fast-sprint`，标记 `default: true`，并更新描述中的“自动落地 main”旧口径）：补齐前置文档核对门禁、完整串并行阶段、批次 CI/release 默认流程、18 槽与租约/恢复默认值、失败提示与文档清单
- 新增 `docs/tide/modes/<mode>.md`（8 个内置 mode + default 使用指南），统一「适用/不适用/前置文档/流程阶段/门禁证据/CI 发布/恢复/成本/示例/与 default 差异」结构
- 扩展 `facet mode list/show/explain`：`list` 展示定位与默认标记，`explain` 展示解析后的治理策略、模板来源与可调参数；`facet mode init --from <base>` 支持从 default 或专用 mode 起步
- 更新 `facet/cli/facet.js` mode 命令说明、`packs/tide-guide/skills/tide-sprint/SKILL.md`（含 mode 选择决策表）、`docs/tide/development-modes-tutorial.md`
- 新增 `docs/tide/workflow-governance.md` 制度规范 + 模板编写指南

### Phase 4：测试迁移与端到端验证
- 更新旧测试中依赖 `autoLand=true`、`SPRINT_RESULT: DONE` 强校验、整包 recover 的断言，改为新语义
- 新增端到端测试（临时 git 仓库 + mock harness/CI）：
  1. 缺 `SPRINT_RESULT` 但证据齐 → 阶段通过；证据缺但写 `DONE` → 失败
  2. 失败在 implement → recover 后 discover/model/specify 不重跑
  3. 5 包并行 → 只 merge 到 integration；无 `sprint release` 时 main 不变
  4. 无绿色 CI / CI SHA 不匹配 → release 拒绝；绿色 CI + 审批 → release 成功且 landedSha 记录
  5. 杀 runner / cancel run → sweep 回收无主 worktree，保留分支提交
  6. mode validate：缺 governance、非法迁移、无 CI 发布策略均 fail-closed
  7. 未指定 mode 时解析到 default mode；default mode 前置文档缺失/蓝图未对齐时在实现前被文档核对门禁拦截
  8. `facet mode explain`/playbook 与 manifest 一致；修改 mode 后未重新生成文档时 `check-mode-docs` 失败
- 回归：
  `node --test test/development-modes.test.mjs test/tide-workstreams.test.mjs test/facet-sprint.test.mjs test/development-document-ledger.test.mjs facet/object-routes.test.mjs && node scripts/check-product-blueprint.mjs --strict product-blueprints/tide.yaml`

### Phase 5：真实运行验证
- 以新模板创建/迁移 Workstream（如 `tide-self-delivery-v1` 新 Run），18 槽并发执行；
- 观察记录：`stateLog`、worktree leases、阶段复用、integration head、CI run 证据、release 审批；
- 在 release 前确认 main 无新推送；通过 `facet sprint ci` + `facet sprint release` 完成一次真实交付并回挂故事证据；
- 同步走一次 default mode（`fast-sprint`）的文档核对门禁与 playbook 展示，确认人和 Agent 都能从 `facet mode list/explain` 看懂流程与差异。

## 5. 验收标准（Definition of Done）

- [ ] 阶段通过不再依赖结尾文本 `SPRINT_RESULT: DONE`，只由运行时证据裁决；`BLOCKED` 仍可主动声明
- [ ] 状态迁移有唯一裁决入口和 `stateLog` 审计，非法迁移 fail-closed
- [ ] 每个 worktree 有租约记录；正常终态自动回收；进程被杀/取消后 sweep 可回收孤儿且保留分支
- [ ] 包完成不自动推 main；集成只有 integration 分支合并；批次 CI 证据绑定精确 SHA
- [ ] `sprint release` 是唯一触发 main 落地的动作，缺 CI/审批/SHA 不匹配均拒绝
- [ ] 失败恢复从失败阶段继续，已通过阶段不重跑
- [ ] 8 个内置 mode 全部带 `governance` 并通过 `facet mode validate`；旧 sprint 记录可读
- [ ] 8 个内置 mode 都有由 manifest 生成的 playbook（人类可读文档 + `facet mode explain --json`）；CI 检查文档与 manifest 无漂移
- [ ] 默认 mode 已确定（`fast-sprint` 标记为 default），未指定 mode 时走 default；default mode 完成前置文档核对门禁与完整批次 CI/release 默认流程打磨
- [ ] `facet mode list --verbose` 与选择指南能让用户/Agent 按问题类型选 mode，并看到各自与 default 的关键差异
- [ ] 现有相关测试与新增测试全部通过；`check-product-blueprint --strict` 通过
- [ ] 制度规范文档、模板示例、CLI/skill 说明同步更新
- [ ] 实际跑一次新流程，确认无自动 land、CI 证据与 release 记录真实落盘

## 6. 风险与约束

1. **兼容性**：旧测试与旧记录假设 per-packet auto-land / marker 强校验；以归一化读取 + 分阶段更新测试处理，不手改历史 sprint JSON。
2. **CI 凭据**：GitHub Actions 触发需要远端权限；设计 provider adapter，无凭据环境可跑 mock/local 验证，但 release policy 默认为 `manual + github-actions`，不能让本地命令冒充 CI 通过。
3. **用户可调但不失控**：模板只能组合白名单门禁与参数；核心不变量由 schema + runtime 硬校验，用户改模板不能关闭。
4. **LLM 自由度**：只约束边界与证据，不约束阶段内做法；移除结束标记硬要求后，提示词仍保留“阻塞请声明”作为辅助信号。
5. **已有产物**：pkt-004 已自动落地 gitee 的历史不可撤销；本次不改写历史，只保证后续流程受控。

## 7. 建议实施顺序

先 Phase 1 + Phase 2 的最小闭环（状态机 + worktree 租约 + 关闭自动 land + 批次 CI/release 门 + 阶段级恢复），跑通测试后，再做 Phase 3 模板化迁移和文档。这样可以先用代码验证硬约束是否正确，再把模板化参数暴露给用户，避免先做一套漂亮配置却没有真实运行时执行力。