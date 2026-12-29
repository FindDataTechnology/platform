# pkt-001 design · 设计映射：Active adapter 消费解析收口（us-ability-training-adapter-consumption · story-evidence 载体）

- 阶段：spec-driven 第 2/5 阶段 · design（设计映射 / 契约设计）
- 规格真源：`docs/tide/sprints/run-ability-training-20261230-033831-1/pkt-001-spec/instance.json`（v0.2.0，status=review）
- 基线：paas-tide 工作树 `4b4b0f3f17`（specify 提交；仓库基线 `a38e0ff70c`）；上游只读基线 `zhiyantai-internal-ability-obs-20261229` @ `48e6fca`（branch `feat/ability-obs-training-20261229`，clean）；Python `/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python`；导出根 `/Users/chengsishi/finddata/obs-training-exports`（含 `2026-12-29-ability-v24-ready` 与 `-package`）
- 阶段结论：设计逐条覆盖 `REQ-CLOSE-01..05` 与 6 个接口契约，不引入规格外能力；兼容/迁移风险全部有结论（§6）；无阻塞性未决项。

## 1. 现状基线（设计阶段实测）

| 事实 | 值 / 位置 |
| --- | --- |
| 工作树 HEAD | `4b4b0f3f17 sprint(run-ability-training-20261230-033831-1): pkt-001 补全故事：…`（仅含 `pkt-001-spec/instance.json` 与占位 `pkt-001-change-summary/instance.json`）；工作区干净（除 `.facet-acp-sessions.json` 运行态文件） |
| 蓝图现状 | `product-blueprints/ability-training.yaml`：`version: 7`（L24）、`updated: 2026-12-30`（L25）、14 条 story；`us-ability-training-adapter-consumption` 在 L343-360，`status: draft`、**无 `links` 字段**；`history` 首条为 v7（L362-365） |
| 蓝图 strict 基线 | `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → `product-blueprints/ability-training.yaml: OK — 14 story(ies), version 7` + `✔ strict 通过`（exit 0） |
| 实时缺口扫描基线 | `scanRepoGaps({ repoRoot: process.cwd(), blueprint: 'ability-training', limit: 0 })` 当前对 `us-ability-training-adapter-consumption` 输出 1 条候选 `metadata.reason = "no-carrier"`（活跃载体 change 尚未建立） |
| openspec CLI | `/opt/homebrew/bin/openspec`（v2.1.0，`@fission-ai/openspec`）；`openspec validate ability-training-heldout-eval-evidence --strict` → `Change 'ability-training-heldout-eval-evidence' is valid`（exit 0）。注意：agent shell 默认 PATH 不含 `/opt/homebrew/bin`，验证命令需显式加 PATH 或用绝对路径 |
| 同型证据包范式 | `openspec/changes/ability-training-heldout-eval-evidence/`：`.openspec.yaml`（`schema: spec-driven` + `created: 2026-12-30`）、`proposal.md`（frontmatter `lane: fix` + `stories:` 单条；正文 `# Change:` / `## Why` / `## Stories` / `## What Changes` / `## 判据口径` / `## Non-goals` / `## Impact`）、`acceptance.yaml`（2 条 `command-succeeds`）、`specs/<change-id>/spec.md`（Purpose + `## ADDED Requirements` 下 3 条 Requirement，每条 `#### Scenario:` + WHEN/THEN）、`tasks.md`（分组 `- [x]`） |
| 声明校验器 | `node scripts/check-story-acceptance-decl.mjs ability-training-heldout-eval-evidence` → `ability-training-heldout-eval-evidence: 2 scenario declaration(s) valid`（exit 0） |
| 既有只读探针 | `scripts/test-ability-training-stories.mjs` 已注册 `us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-1`（L2002-2214）与 `…-2`（L2216-2364）；环境变量 `ABILITY_TRAINING_UPSTREAM_REPO` / `ABILITY_TRAINING_EXPORTS_DIR` / `ABILITY_TRAINING_PYTHON`（L34-88）；成功输出 `pass <story>.<scenario>: …`，失败 `fail <story>.<scenario>: …` exit 1，依赖缺失 exit 2 |
| 上游只读事实 | `zhiyantai-internal-ability-obs-20261229` 工作区 clean @ `48e6fca feat(bench-obs): resolve and verify the active adapter for consumption (v30)`；`/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python` 存在；导出根含 v24 ready 包 |
| specify 阶段验证交接 | `acc-ability-training-adapter-consumption-1` pass（exit 0）；`acc-…-2` pass（exit 0）；上游 `pytest -q tests/test_bench_obs_runtime.py -k "adapter_consumption or heldout_eval"` 5 passed / 0 failed（约 7.22s）；两条 target 命令在本机可复跑 |
| 全仓 `changes --strict` 现状 | `node scripts/check-product-blueprint.mjs changes --strict` 当前为红：17 处既有违规（其它 change 的 `STORIES_SECTION_MISMATCH` / `STORY_DECLARATION_MISSING`、测试工作台未检出 `zhiyantai-internal` sibling 仓导致 `STORY_LINK_REPO_UNRESOLVED` 等），与本包无关 → **不作为本包门禁**（见 §6-R2） |

## 2. 模块与文件映射（规格 → 文件）

本包是「收口 / story-evidence 载体」性质：**不新增运行时代码、不修改上游实现、不修改检查器**，只新增 evidence change 包 + 蓝图双侧登记 + 真跑取证。

### 2.1 本仓 `paas-tide` 工作树（改动面）

| 规格条目 | 文件 | 变更 |
| --- | --- | --- |
| REQ-CLOSE-01 (a)(b)(c)(d) | `openspec/changes/ability-training-adapter-consumption-evidence/.openspec.yaml` | 新增：`schema: spec-driven` + `created: 2026-12-30` |
| REQ-CLOSE-01 (b) | `openspec/changes/ability-training-adapter-consumption-evidence/proposal.md` | 新增：frontmatter `lane: fix`、`stories: [us-ability-training-adapter-consumption]`；正文 `# Change:` / `## Why` / `## Stories` / `## What Changes` / `## 判据口径` / `## Non-goals` / `## Impact`（§3.2） |
| REQ-CLOSE-01 (e) / REQ-CLOSE-02 | `openspec/changes/ability-training-adapter-consumption-evidence/acceptance.yaml` | 新增：恰 2 条 `command-succeeds` 声明（§3.3） |
| REQ-CLOSE-01 (c) | `openspec/changes/ability-training-adapter-consumption-evidence/specs/ability-training-adapter-consumption-evidence/spec.md` | 新增：Purpose + `## ADDED Requirements` 两条场景证据 Requirement + 一条「声明与蓝图双侧登记」Requirement（§3.4） |
| REQ-CLOSE-01 (d) | `openspec/changes/ability-training-adapter-consumption-evidence/tasks.md` | 新增：分组 `- [x]` 清单，逐项对应实现阶段真跑输出（§3.5） |
| REQ-CLOSE-03 | `product-blueprints/ability-training.yaml` | 修改：给 `us-ability-training-adapter-consumption` 增 `links: {repos: [zhiyantai-internal], changes: [ability-training-adapter-consumption-evidence]}`；`version: 7 → 8`；`updated: 2026-12-30`；`history` 首部追加 v8 条目（§3.6）。故事 `status: draft`、两条 acceptance 逐字不变 |
| 设计文档 | `docs/tide/sprints/run-ability-training-20261230-033831-1/pkt-001-design.md` | 新增（本文件） |

### 2.2 复用但不修改的模块（接口已由实测核对）

| 模块 / 文件 | 角色（为什么不需要改） |
| --- | --- |
| `scripts/test-ability-training-stories.mjs` | 既有两条只读探针已逐项断言两条验收场景（§4.5）；specify 阶段实测 pass；按 nonGoal 不修改（除非实现阶段复跑暴露真实缺口才最小改动并记录） |
| `lib/story-evidence-decl.js` | `readAcceptanceDecl` / `validateAcceptanceDecl`（decl 解析、`command→target` 归一、字段保留、故事/场景存在性与 `links.changes` 登记校验） |
| `scripts/check-story-acceptance-decl.mjs` | 对单个 change 执行声明校验，输出 `N scenario declaration(s) valid` |
| `scripts/check-product-blueprint.mjs` + `lib/blueprint-rules.js` | 蓝图 strict 校验（`validateBlueprint` 含 links 形状 L251-300、history 校验 L517-536、`checkVersionMonotonic` L669-719 对 `git show HEAD:` 版本比对、`parseChangeStoryDeclaration` L820 / `parseStoriesSection` L834 / `validateChangeStoryDeclaration` L860-930、`crossCheckRelations` L946+） |
| `lib/goal-loop-scanner.js` | `listActiveChanges`（L111-135：枚举 `openspec/changes/<id>` 非 archive 目录，且有 `tasks.md`/`tasks.yaml`/`proposal.md` 之一）；`scanRepoGaps`（L361+）no-carrier 分支（L432-439）与归档兜底分支（L440-444） |
| `openspec/changes/ability-training-*-evidence/*`（7 个既有包）与 `openspec/changes/archive/**` | **不动**；作为同型范式与回归边界 |
| 上游 `zhiyantai-internal-ability-obs-20261229` @ `48e6fca` | **只读**：仅执行 `python -m pytest -q tests/test_bench_obs_runtime.py -k "adapter_consumption or heldout_eval"` 与探针内的 `bench_obs.py resolve-active-adapter` / `rollback-adapter` 调用；不改代码/测试/工作区 |

## 3. 数据 / 文件契约（实现按此逐字对齐）

### 3.1 `.openspec.yaml`

```yaml
schema: spec-driven
created: 2026-12-30
```

（与 `ability-training-heldout-eval-evidence/.openspec.yaml` 同形；`created` 供 `loadChanges` 读取为 change 创建日期。）

### 3.2 `proposal.md`

frontmatter（YAML）：

```yaml
---
lane: fix
stories:
  - us-ability-training-adapter-consumption
---
```

正文固定二级标题（顺序对齐 heldout-eval-evidence）：`# Change: ability-training-adapter-consumption-evidence`、`## Why`、`## Stories`、`## What Changes`、`## 判据口径`、`## Non-goals`、`## Impact`。

约束（来自 `lib/blueprint-rules.js` 解析器，逐条核对）：
- `## Stories` 段**恰只能出现一个**被反引号包裹的 ID 形态 token：`us-ability-training-adapter-consumption`。写法：``- `us-ability-training-adapter-consumption` — 作为 r-runtime-engineer，希望…``；**角色名/其它标识符不得用反引号**（`r-runtime-engineer`、`r-model-reviewer` 均匹配 `ID_RE`，一旦反引号会被 `parseStoriesSection` 收进 section ids → `STORIES_SECTION_MISMATCH`，v25 package-integrity evidence 已撞过此坑）。
- `## Why`：说明故事已由上游 `zhiyantai-internal` v30（commit `48e6fca`）实现并在上一轮 pkt-001 落地，但缺少活跃 evidence change 与蓝图 `links.changes` 导致实时扫描仍报 no-carrier 缺口；本 change 只登记可复跑场景证据并补齐载体链接。
- `## What Changes`：列出复用既有两条只读探针（acc-…-1 / acc-…-2 各自核验要点）、新增 `acceptance.yaml` / delta spec / `tasks.md`、蓝图双侧登记（`links.repos: [zhiyantai-internal]`、`links.changes: [ability-training-adapter-consumption-evidence]`，`status` 保持 `draft`）。
- `## 判据口径`：记录实现阶段实跑结果（两条探针 pass、上游 pytest 5 passed；数字/错误码与 §3.4 一致）。
- `## Non-goals`：不新增上游实现、不改探针逻辑、不手改 story `status=verified`、不自动归档本 change、不运行真实 GPU 训练/推理。
- `## Impact`：脚本无改动；新增 `openspec/changes/ability-training-adapter-consumption-evidence/*` 与 `product-blueprints/ability-training.yaml`。

### 3.3 `acceptance.yaml`（story-evidence-binding）

顶层 `scenarios:` 数组**恰 2 项**，字段逐字：

```yaml
scenarios:
  - story: us-ability-training-adapter-consumption
    scenario: acc-ability-training-adapter-consumption-1
    kind: command-succeeds
    target: node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-1
    expect: "pass"
  - story: us-ability-training-adapter-consumption
    scenario: acc-ability-training-adapter-consumption-2
    kind: command-succeeds
    target: node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-2
    expect: "pass"
```

约束（`lib/story-evidence-decl.js` 实测逻辑）：
- 使用 `target`（不要用 `command:`；虽然读取器会把 `command` 折叠到 `target`，统一用 `target`）。
- 不得出现未加引号、以 `!` 开头的行（`findUnquotedBangCommand` 会拒）。
- `expect` 加引号写 `"pass"`；`target` 不含绝对路径、不内联 `ABILITY_TRAINING_*` 环境变量（由门禁/探针环境注入）。
- story / scenario id 必须存在于蓝图（当前蓝图 L347-359 两条 acceptance id 匹配）；且蓝图 `links.changes` 必须含本 change（`ACCEPTANCE_RELATION_UNREGISTERED` 会拦），因此实现阶段需在**同一提交状态**里同时落 change 包与蓝图 links 后再跑校验器。

### 3.4 `specs/ability-training-adapter-consumption-evidence/spec.md`

结构对齐 `ability-training-heldout-eval-evidence/specs/.../spec.md`：
- 标题 `# ability-training-adapter-consumption-evidence Specification` + `## Purpose`。
- `## ADDED Requirements` 下三条 Requirement，每条含 `#### Scenario:` 与 `- **WHEN**` / `- **THEN**`：
  1. `### Requirement: acc-ability-training-adapter-consumption-1 证据`：THEN 判据覆盖蓝图原文——13 键 `active_adapter.json`（`schema=bench-observation-active-adapter.v1`、`adapter_id`、`adapter_digest`、`run_id`、`adapter_dir`、`base_model`、`base_model_revision`、`tokenizer`、`tokenizer_revision`、`adapter_format`、`peft_config`、`adapter_manifest_digest`、`verified_files_digest`）；解析时重核 active record、run、`adapter_manifest` 与 `adapter_dir` 内文件摘要一致；A→B→A 随 active 指针即时变化、同一 active 重复输出字节一致；只读不改 registry/active/audit 且不复制权重。
  2. `### Requirement: acc-ability-training-adapter-consumption-2 证据`：缺文件 `ACTIVE_ADAPTER_MISSING`、内容/摘要漂移 `ACTIVE_ADAPTER_MUTATED`、provenance 不一致 `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`；均非零退出、不写出/不覆盖 `active_adapter.json`、不改 active 指针、失败前后 registry active/audit 与 adapter 文件指纹不变；rollback 到另一有效已登记 adapter 后解析恢复成功。
  3. `### Requirement: 声明与蓝图双侧登记`：`acceptance.yaml` 两条 `command-succeeds` 声明 + 蓝图 `links.changes` 登记本 change、`links.repos` 含 `zhiyantai-internal`、`status` 保持 `draft`；`check-story-acceptance-decl.mjs` 与 `check-product-blueprint.mjs --strict` 可校验。

### 3.5 `tasks.md`

分组（对齐 heldout-eval-evidence）：
1. `## 1. 场景证据与声明`：1.1 复用 acc-…-1 探针；1.2 复用 acc-…-2 探针；1.3 新增 `acceptance.yaml`；1.4 新增 delta spec 与 tasks。
2. `## 2. 蓝图载体登记`：2.1 蓝图 `us-ability-training-adapter-consumption` 登记 `links.repos/links.changes`，`status` 保持 `draft`。
3. `## 3. 验证（2026-12-30 实测）`：逐条记录实现阶段真跑的命令与结果（两条探针 pass、`check-story-acceptance-decl` valid、`openspec validate --strict` valid、蓝图 strict 通过 version 8、`scanRepoGaps` noCarrier=0、上游 pytest 5 passed、loop-3/heldout-eval 探针不回归、`git diff --check` exit 0）。
4. `## Workflow follow-up`：说明归档时 delta spec 合并进 `openspec/specs/...`，`status` 由 Tide gate/verdict 按场景证据判定，上游实现位于 `zhiyantai-internal@48e6fca`。

约束：所有项 `- [x]` 只能在其对应命令真跑通过后勾选；任何未通过/未运行的项不得勾选，须在 change-summary / 结果里如实报 BLOCKED（REQ-CLOSE-05）。

### 3.6 蓝图 `product-blueprints/ability-training.yaml` 改动契约

- 故事 `us-ability-training-adapter-consumption`（L343 起）在 `status: draft` 之后、`roles:` 之前插入（对齐 heldout-eval L224-226 的缩进与顺序）：

```yaml
    links:
      repos: [zhiyantai-internal]
      changes: [ability-training-adapter-consumption-evidence]
```

- 头部：`version: 7` → `version: 8`；`updated: 2026-12-30` 保持。
- `history:` 首部（v7 条目之前）新增：

```yaml
  - version: 8
    date: 2026-12-30
    note: 为 us-ability-training-adapter-consumption 补登活跃 evidence change（ability-training-adapter-consumption-evidence）与 links.repos/links.changes，接住上游 v30 的 resolve-active-adapter 只读消费解析与既有只读场景探针；故事 status 保持 draft，verified 由 Tide gate/verdict 按场景证据判定
```

- 不得改动：故事 `title/as_a/i_want/so_that/roles/domains/status` 与两条 acceptance 的 `id/given/when/then` 文本；其它故事与历史条目。
- strict 版本校验依据（`scripts/check-product-blueprint.mjs` → `committedCopy` 读 `git show HEAD:<rel>` → `checkVersionMonotonic`）：工作树内容指纹相对 HEAD（v7）发生变化时，`version` 必须 `> 7`（`WARN_VERSION_NOT_BUMPED` 在 strict 下升级为 error），且当前版本 `8` 必须在 `history[]` 有对应条目（`WARN_BLUEPRINT_HISTORY_CURRENT_MISSING` → strict error）。

## 4. 调用链 / 数据流

### 4.1 声明校验链：`node scripts/check-story-acceptance-decl.mjs ability-training-adapter-consumption-evidence`

1. 读取 `openspec/changes/<changeId>/acceptance.yaml` → `readAcceptanceDecl`：`findUnquotedBangCommand` 守卫 → `js-yaml` 解析 → 校验 `scenarios[]` 非空/条目为对象/`story`/`scenario` 匹配 `ID_RE`/`kind` 非空 → 归一 payload（`command` 折叠为 `target`，保留 `target/expect/rubric/steps/...`）→ 生成 dotted id `<story>.<scenario>`。
2. `loadBlueprints(repoRoot)` 读工作树蓝图 → `validateAcceptanceDecl`：每个 `story` 在蓝图存在（`ACCEPTANCE_STORY_UNKNOWN`）、`scenario` 在 `story.acceptance[].id` 中（`ACCEPTANCE_SCENARIO_UNKNOWN`）、`story.links.changes` 含本 `changeId`（`ACCEPTANCE_RELATION_UNREGISTERED`）。
3. 成功输出 `<changeId>: 2 scenario declaration(s) valid`，exit 0；失败打印 `CODE path: message`，exit 1。

### 4.2 openspec 结构校验：`openspec validate ability-training-adapter-consumption-evidence --strict`

- 读取 `.openspec.yaml`、`proposal.md`、`specs/ability-training-adapter-consumption-evidence/spec.md`、`tasks.md`，校验 schema 与 delta spec 格式；成功输出 `Change 'ability-training-adapter-consumption-evidence' is valid`，exit 0（与既有 heldout-eval-evidence 实测输出一致）。
- 执行时环境 PATH 需含 `/opt/homebrew/bin`（v2.1.0）。

### 4.3 蓝图 strict 校验：`node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`

- `check({ root, strict: true, files: [ability-training.yaml], changes: false })`：
  - `validateBlueprint`：故事/链接形状（`links.changes` 为合法 change id 数组、`links.repos` 合法且去重、非空 repos 必须配非空 changes）、acceptance 三段非空且 id 唯一、history 条目 `{version,date,note}` 合法且 `version <= doc.version`；
  - `committedCopy`（`git show HEAD:product-blueprints/ability-training.yaml`）→ `checkVersionMonotonic`：内容变动要求 version 递增，version 8 必须有 history 条目；
  - `--strict` 将非 legacy warning 升级为 error；成功输出 `product-blueprints/ability-training.yaml: OK — 14 story(ies), version 8` + `✔ strict 通过`，exit 0。
- 注意：该单文件模式**不执行** `crossCheckRelations`（那在 `changes` 子命令里）；双侧登记的另一端由 §4.1 的 `ACCEPTANCE_RELATION_UNREGISTERED` 校验 + `proposal.stories`/`## Stories` 一致性规则（`validateChangeStoryDeclaration`，会在 `tide blueprint impact`/`changes` 路径触发）共同保证。本包提案遵守 §3.2 的单 id bullet 约束，不新增 `STORIES_SECTION_MISMATCH` / `RELATION_ONE_SIDED`。

### 4.4 实时缺口扫描收口：`scanRepoGaps({ repoRoot, blueprint: 'ability-training', limit: 0 })`

1. `listActiveChanges(repoRoot)` 枚举 `openspec/changes/<id>`（跳过 `archive/`），保留含 `tasks.md`/`tasks.yaml`/`proposal.md` 的目录 → 新 change 进入 `activeIds`。
2. 遍历 `ability-training` 非 `verified` 故事：`linked = story.links.changes`；命中 `linked.some(c => activeIds.has(c))` → `continue`（不再落到 `linked.length === 0` 的 `no-carrier` 分支）。
3. 断言：候选列表中不存在 `metadata.storyId === 'us-ability-training-adapter-consumption' && metadata.reason === 'no-carrier'` → 输出 `{"noCarrier":0}`、exit 0。
4. 归档后兼容：若后续 change 被归档进 `openspec/changes/archive/`，`archivedIds` 命中后 `localUnknown.length === 0` → 仍不报缺口，关系不因归档断裂。

### 4.5 场景探针执行链（既有，只读复跑）

`script = scripts/test-ability-training-stories.mjs`；入口分派 `CHECKS[`${story}.${scenario}`]`（L417/L2366），依赖检查 `requireDependency(上游仓库, 导出根)` + `scripts/bench_obs.py` 存在性，成功 `console.log(pass <story>.<scenario>: detail)` exit 0，失败 `fail …` exit 1/2。

- **acc-ability-training-adapter-consumption-1**（L2002-2214）：`withTmp` → `writeLoopInputs`（v24 ready 包 3 split 共 9 行）→ `setupLoop` A(seed 42)/B(43) → `buildLoopReport` A/B good 报告 → `applyLoopGate` 登记 A（校验 `record.adapter_dir === run.adapter_dir`、`record.run_dir === realpath(runDir)`、既有字段齐全、`adapter-status valid=true`）→ `resolve-active-adapter --registry REG --out out/active-a.json`：断言顶层恰 13 键、`schema=bench-observation-active-adapter.v1`、字段与 record/run 一致、`verified_files_digest === adapter_digest` 且等于 JS 重算的 `{相对路径: sha256}` canonical digest、文件字节 = `JSON.stringify(sorted, null, 2)+\n`、重复解析与覆盖写 sha256 一致、`snapshotTree` 指纹证明 registry/adapter 只读且仅新增 `out/*.json`、空 registry 报 `NO_ACTIVE_ADAPTER` → 晋升 B 后解析得 B（字节不同）→ `rollback-adapter` 回 A 后解析得 A 且字节与首次 A 相同。
- **acc-ability-training-adapter-consumption-2**（L2216-2364）：A、B 登记后先晋升 B 再 rollback 回 A（`active=A`, previous=B）；预置 guard out 文件与新 out 路径；`expectReject(code,label)` 逐反例（删 `weights.bin` / 删 `adapter_manifest.json` → `ACTIVE_ADAPTER_MISSING`；改 `weights.bin` 追加字节 / 新增 `extra.bin` / manifest 追加空格 → `ACTIVE_ADAPTER_MUTATED`；改 A record `base_model` / 改 record `adapter_dir` 指副本 / 改 run provenance / 改 active `base_model` → `ACTIVE_ADAPTER_PROVENANCE_MISMATCH`）：断言 exit 1、stderr 含对应 code、stdout 不输出文档、guard 字节不变、fresh out 与父目录未创建、registry+adapter 指纹与整树 diff 零变化、active 仍为 A；保留 A 篡改后 CLI `rollback-adapter --to B` → 解析恢复成功输出 B（`verified_files_digest === B.adapter_digest`）。
- 只写 `os.tmpdir`，不写库、不改上游仓、不写 `obs-training-exports`。

### 4.6 上游回归：`cd zhiyantai-internal-ability-obs-20261229 && python -m pytest -q tests/test_bench_obs_runtime.py -k "adapter_consumption or heldout_eval"`

- 预期 5 passed / 0 failed（`adapter_consumption` 2 条 + 既有 `heldout_eval` 3 条）。

## 5. 关键设计取舍与备选方案

- **D1 载体形态固定为 5 文件 evidence change 包（`lane: fix` + `stories`）**：`tide-flow` 明令 story-evidence 不单独立 deep change；与同蓝图 7 个 `*-evidence` 包完全同构，`openspec validate --strict` / `check-story-acceptance-decl` / `loadChanges` 已被既有包验证。备选（把证据塞进旧 change 或修改上游写新 change）均违反规格 nonGoal，否。
- **D2 不改探针、不改上游、不改检查器**：探针两场景已逐项覆盖蓝图验收（§4.5），specify 阶段实测 pass；实现阶段只复跑取证并登记。备选（顺手重构探针/抽公共 helper）会增加回归面且无助于收口，否。
- **D3 `acceptance.yaml` target 用相对命令、不内联环境变量与绝对路径**：由门禁/运行环境注入 `ABILITY_TRAINING_*`；便于跨机复现与门禁直接执行（规格已固化裁定）。备选（内联 `/Users/chengsishi/...` 绝对路径）不可移植，否。
- **D4 蓝图 version 7→8 + history v8，且只加 links**：`--strict` 对 HEAD 副本做单调校验并要求当前版本有 history 条目，故必须抬版本；不触碰 story status 与 acceptance 文本（规格 REQ-CLOSE-03 禁止弱化判据/手改 verified）。
- **D5 `## Stories` 段只出现唯一反引号 story id**：实现 `parseStoriesSection` 会抓取该段内所有反引号 ID 形态 token；避免 `STORIES_SECTION_MISMATCH`（同蓝图 v25 evidence 已发生过）。角色名写纯文本。
- **D6 `tasks.md` 勾选纪律**：所有 `[x]` 必须对应实现阶段真实执行过的命令输出（命令 + 结果摘要），在 `## 判据口径` 与 change-summary 同步记录；任何依赖缺失（上游仓/venv/v24 包/openspec 不可用）或失败 → 不勾选、如实报 BLOCKED（A2A `packet_blocked`），不伪造输出。
- **D7 不归档、不合并**：本 change 保持 active 以接住 no-carrier 缺口；归档由后续 Tide gate/verdict/closeout 流程处理（归档后仍不回归缺口，§4.4-4）。
- **D8 不追求修绿全仓 `changes --strict`**：该命令在本工作台基线已有 17 处无关红（含 sibling 仓未检出），修它属规格外范围；本包只用声明校验器（含 `links.changes` 断言）+ 单文件 strict + 探针断言闭环。

## 6. 兼容 / 迁移风险与结论

| # | 风险 | 影响面 | 结论 / 缓解 | 守护命令 |
| --- | --- | --- | --- | --- |
| R1 | 改蓝图未抬版本或漏写 history 条目 | `--strict` 把 `WARN_VERSION_NOT_BUMPED` / `WARN_BLUEPRINT_HISTORY_CURRENT_MISSING` 升为 error | **已消除**：严格按 §3.6 写 `version: 8`、`updated`、history v8 首条；只改 links 不碰其它字段 | `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` |
| R2 | 全仓 `changes --strict` 基线红（17 处无关违规 + 本工作台未检出 `zhiyantai-internal` sibling 仓） | 若被当作本包门禁会误判失败 | **不作为门禁**；用 `check-story-acceptance-decl.mjs`（validateAcceptanceDecl 直接读工作树蓝图 links）+ 单文件 strict + 探针闭环；`links.repos: [zhiyantai-internal]` 仍按规格登记（供 Tide 联邦/看板解析） | `node scripts/check-story-acceptance-decl.mjs ability-training-adapter-consumption-evidence` |
| R3 | `proposal.md` 的 `## Stories` 段出现多余反引号 ID → `STORIES_SECTION_MISMATCH` | `loadChanges`/关系校验会报错 | **已消除**：§3.2 约束该段仅一个反引号 story id，角色名不用反引号；与 heldout-eval 同形 | `node scripts/check-product-blueprint.mjs changes --strict`（只观察本包 `STORIES_SECTION_MISMATCH` 计数为 0；不要求该命令整体 exit 0） |
| R4 | `acceptance.yaml` 写法漂移（用 `command:`、`!` 开头未引号、`expect` 未加引号、少字段/多条目） | `readAcceptanceDecl` 校验失败或载荷丢弃 | **已消除**：§3.3 逐字模板（`target` + `expect: "pass"`，2 条）；实测读取器归一规则 | `check-story-acceptance-decl.mjs <id>` |
| R5 | 声明校验先于蓝图 links 执行 → `ACCEPTANCE_RELATION_UNREGISTERED` | 校验器依赖工作树蓝图已含 `links.changes` | **已消除**：实现阶段同一提交状态内同时落 change 包与蓝图 links，再跑校验 | 同上 |
| R6 | `openspec` 不在 agent shell PATH（位于 `/opt/homebrew/bin/openspec`，v2.1.0） | 命令 not found 被误判 | **已明确**：验证命令使用 `/opt/homebrew/bin/openspec validate ability-training-adapter-consumption-evidence --strict` 或先 `export PATH="/opt/homebrew/bin:$PATH"` | openspec validate 输出 valid |
| R7 | 外部依赖缺失或漂移（上游只读仓 `@48e6fca` / `obs-training-exports` v24 包 / `law-bench-internal/.venv/bin/python`） | 探针 exit 2 dependency gap、pytest 失败 → 无法取证 | **当前实测均在位**；实现阶段复跑前复核（head=48e6fca、v24 ready 包存在、venv 存在）；若任一缺失或探针失败 → 如实 BLOCKED，不勾选 tasks、不伪造证据 | 两条探针命令 + 上游 pytest |
| R8 | 探针/命令产生副作用 | 不应改上游仓、导出根、registry | **已核对**：探针只写 `os.tmpdir`；`resolve-active-adapter` 只写 `--out`（临时目录）；pytest 纯 `tmp_path`；`git -C 上游 status` 应保持 clean | `git -C /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 status --short` 空 |
| R9 | 既有 evidence change / 归档 / 其它故事回归 | 仅追加新包与单故事 links | **零迁移**：不改既有 change/归档/扫描器/探针/上游代码；无 DB/schema/HTTP/配置变更；loop-3 与 heldout-eval 探针复跑作回归 | loop-3、heldout-eval-1/2 探针 pass |
| R10 | 手改 story `status` 为 `verified` 或假归档 | 违反收口模式约束 | **禁止**：按 §3.6 保持 `draft`；verified 仅由 Tide gate/verdict 按场景证据判定；本 change 不归档 | 蓝图 diff 复核 + `grep` 确认 status 仍 draft |

## 7. 验证策略（测试层级 / 关键用例 / 运行命令）

层级：① 声明/结构机检（无副作用）→ ② 两条场景只读探针（临时目录）→ ③ 上游 pytest 子集 → ④ 回归探针 → ⑤ 缺口扫描收口 → ⑥ 空白检查。所有命令在实现阶段真跑，输出写入 `tasks.md` 与 change-summary。

```bash
# ① 结构与声明
export PATH="/opt/homebrew/bin:$PATH"
/opt/homebrew/bin/openspec validate ability-training-adapter-consumption-evidence --strict
#   期望 exit 0：Change 'ability-training-adapter-consumption-evidence' is valid
node scripts/check-story-acceptance-decl.mjs ability-training-adapter-consumption-evidence
#   期望 exit 0：ability-training-adapter-consumption-evidence: 2 scenario declaration(s) valid
node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml
#   期望 exit 0：… OK — 14 story(ies), version 8 + ✔ strict 通过（无 STRICT_* 警告升级）

# ② 两条验收场景探针（必要时注入外部路径；本机默认亦可自动发现）
ABILITY_TRAINING_UPSTREAM_REPO=/Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 \
ABILITY_TRAINING_EXPORTS_DIR=/Users/chengsishi/finddata/obs-training-exports \
ABILITY_TRAINING_PYTHON=/Users/chengsishi/finddata/law-bench-internal/.venv/bin/python \
node scripts/test-ability-training-stories.mjs --story us-ability-training-adapter-consumption --scenario acc-ability-training-adapter-consumption-1
#   期望 exit 0：pass us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-1: …
# 同上 --scenario acc-ability-training-adapter-consumption-2
#   期望 exit 0：pass us-ability-training-adapter-consumption.acc-ability-training-adapter-consumption-2: …

# ③ 上游 pytest 子集
cd /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 && \
  /Users/chengsishi/finddata/law-bench-internal/.venv/bin/python -m pytest -q tests/test_bench_obs_runtime.py \
  -k "adapter_consumption or heldout_eval"
#   期望：5 passed（adapter_consumption 2 + heldout_eval 3），0 failed

# ④ 既有探针回归（同一 ABILITY_TRAINING_* 前缀）
node scripts/test-ability-training-stories.mjs --story us-ability-training-loop --scenario acc-ability-training-loop-3
node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-1
node scripts/test-ability-training-stories.mjs --story us-ability-training-heldout-eval --scenario acc-ability-training-heldout-eval-2
#   期望均 exit 0，输出 pass …

# ⑤ 实时缺口扫描收口
node --input-type=module -e "import { scanRepoGaps } from './lib/goal-loop-scanner.js'; const r = scanRepoGaps({ repoRoot: process.cwd(), blueprint: 'ability-training', limit: 0 }); const hit = r.candidates.filter((c) => c.metadata?.storyId === 'us-ability-training-adapter-consumption' && c.metadata?.reason === 'no-carrier'); console.log(JSON.stringify({ noCarrier: hit.length })); process.exit(hit.length === 0 ? 0 : 1);"
#   期望 exit 0：{"noCarrier":0}

# ⑥ 收尾与只读复核
git diff --check
#   期望 exit 0，无输出
git -C /Users/chengsishi/finddata/zhiyantai-internal-ability-obs-20261229 status --short
#   期望空输出（上游仓未被改动）
```

基线备注：specify 阶段交接已记录 ② 两条探针 pass（exit 0）、③ pytest 5 passed / 0 failed；设计阶段复核了 ① 的当前基线（蓝图 strict v7 通过、heldout-eval-evidence openspec validate valid / 声明 valid）与 ⑤ 当前仍为 1 条 no-carrier 候选。实现阶段必须在改动落地后重跑 ①-⑥ 并据实记录输出，不复用旧输出冒充新结果。

## 8. 规格覆盖核对矩阵

| 规格条目 | 设计章节 | 关键验证 |
| --- | --- | --- |
| REQ-CLOSE-01（evidence change 5 文件包，无占位） | §2.1 §3.1-3.5 §5-D1/D2/D5 | `/opt/homebrew/bin/openspec validate ability-training-adapter-consumption-evidence --strict`；文件存在性 + `- [ ]` 计数 0 |
| REQ-CLOSE-02（acceptance.yaml 2 条 command-succeeds + 真跑 pass） | §2.1 §3.3 §4.1 §6-R4/R5 | `node scripts/check-story-acceptance-decl.mjs ability-training-adapter-consumption-evidence`；两条 target 原样执行 exit 0 以 `pass …` 开头 |
| REQ-CLOSE-03（蓝图 links 双侧登记、version 8、status 保持 draft、无 no-carrier） | §2.1 §3.6 §4.3 §4.4 §5-D4/D7 §6-R1/R3/R10 | `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`；`scanRepoGaps` noCarrier=0；蓝图 diff 复核 |
| REQ-CLOSE-04（两场景证据 + 上游 pytest + 回归探针） | §2.2 §4.5 §4.6 §7 ②③④ | 两条探针命令 pass；pytest 5 passed；loop-3 + heldout-eval 1/2 pass |
| REQ-CLOSE-05（机检全跑、诚实边界、`git diff --check`） | §5-D6 §6-R6/R7/R8 §7 ①-⑥ | 全部命令真跑输出写入 `tasks.md`/change-summary；失败或依赖缺失即 BLOCKED、不勾选 |

## 9. 规格勘误记录（design 阶段）

- 无规格缺口，不改 `pkt-001-spec` v0.2.0。设计阶段仅补充环境落点说明（`openspec` CLI 位于 `/opt/homebrew/bin/openspec` v2.1.0；agent shell PATH 需显式补 `/opt/homebrew/bin`），以及验证策略中把非门禁的全仓 `changes --strict` 排除在判据之外（§6-R2）。