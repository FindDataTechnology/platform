# story-evidence-binding Specification

## Purpose
定义「change→蓝图场景」证据声明契约（`acceptance.yaml`）、派发桥接（声明合并进 tide 卡片 acceptance，id 统一 `<story>.<scenario>`）与校验红线（引用不存在的故事/场景或未登记关系即红）——修复「聚合器在等证据、没有 producer 产证据」的管道断裂，使故事级 verdict 可凭真实交付爬上 verified。

## Requirements

### Requirement: change 可声明覆盖的蓝图场景

change 目录 MAY 含 `acceptance.yaml`，结构 `scenarios: [{ story, scenario, kind, ...载荷 }]`。`story`/`scenario` SHALL 为合法 id；`kind` SHALL 非空（gate 探针词表由探针家族 own，声明层不复制）。无该文件 MUST 视为零声明（合法，非错误）。

#### Scenario: 合法声明出口带点号 id

- **WHEN** `readAcceptanceDecl` 读 `scenarios: [{story: us-x, scenario: ac-1, kind: command-succeeds, command: "node --test t.mjs"}]`
- **THEN** 返回 `[{id: "us-x.ac-1", story: "us-x", scenario: "ac-1", kind: "command-succeeds", command: ...}]`

#### Scenario: 坏声明逐条报码

- **WHEN** story 含非法字符或缺 kind 或 YAML 不可解析
- **THEN** 分别报 `ACCEPTANCE_STORY_INVALID` / `ACCEPTANCE_KIND_MISSING` / `ACCEPTANCE_YAML_INVALID`，非零退出

### Requirement: 引用校验三红

声明 SHALL 经 `validateAcceptanceDecl` 与蓝图交叉核验：①故事不存在 → `ACCEPTANCE_STORY_UNKNOWN`；②故事无该场景（错误讯息列出真实场景集）→ `ACCEPTANCE_SCENARIO_UNKNOWN`；③change 不在该故事 `links.changes` → `ACCEPTANCE_RELATION_UNREGISTERED`。

#### Scenario: 悬空声明即红

- **WHEN** 声明引用 `us-ghost.ac-1` 且蓝图无 `us-ghost`
- **THEN** 非零退出并指名 `us-ghost`

#### Scenario: 未登记关系即红

- **WHEN** change `another-change` 声明覆盖 `us-x.ac-1` 而 `us-x.links.changes` 不含它
- **THEN** `ACCEPTANCE_RELATION_UNREGISTERED`（先做双侧登记）

### Requirement: 派发桥接

`tide-run-backlog` SHALL 在构建卡片时读 change 的声明、经校验后合并进 acceptance（`ticks` 之后、id 原样）；声明无效 SHALL 拒派发并逐条打印错误；无声明 MUST 保持原卡片形状不变。

#### Scenario: 声明进入卡片

- **WHEN** 派发一个带合法 `acceptance.yaml` 的 change
- **THEN** 输出 `+N 条故事场景证据（<ids>）`，卡片 acceptance 含点号 id 项

#### Scenario: 无效声明不派发

- **WHEN** 声明指向不存在的场景
- **THEN** 打印 `ACCEPTANCE_SCENARIO_UNKNOWN` 并跳过该 change，不进波次

### Requirement: 校验入口接入

`check-product-blueprint changes` SHALL 把每个 change 的声明校验结果放入 errors（非 warning），使悬空声明在立账期就被拒。

#### Scenario: 全仓 strict 绿

- **WHEN** 于本 change 落地后跑 `node scripts/check-product-blueprint.mjs changes --strict`
- **THEN** 退出 0

#### Scenario: 人为改坏一处即红

- **WHEN** 把某声明的 scenario 改成 `ac-ghost`
- **THEN** 非零退出并指名该文件与该码

### Requirement: 全场景声明覆盖门禁（open 阻断 / 归档冻结）

当 open change 的 `proposal.md` 声明了蓝图故事时，系统 SHALL 核对该 change 的 `acceptance.yaml` 是否声明该故事全部场景；缺任一场景 MUST 产出 `SCENARIO_NOT_DECLARED` error（`check-product-blueprint changes --strict` 非零退出），`tide-archive-sweep` 归档判定 MUST 以 `acceptanceOk=false` 拒绝归档。`story: none` 或未声明故事的 change MUST 不触发门禁；已归档历史缺声明 MUST 仅作为审计债务，不追溯判红。

#### Scenario: open change 缺 acceptance.yaml 或漏场景即红

- **WHEN** open change 声明了故事的 2 条场景，但 `acceptance.yaml` 缺失或只声明其中 1 条
- **THEN** `check-product-blueprint changes` 退出 1 并报缺失场景的 `SCENARIO_NOT_DECLARED`；只声明 2/2 时退出 0

#### Scenario: 归档判定与历史冻结

- **WHEN** 归档候选 change 的 `acceptanceOk=false`；或检查历史归档 change 缺 `acceptance.yaml`
- **THEN** `archiveDecisionFor` 返回 `ready=false` 且 reason 指明 `acceptance coverage missing`；历史归档仅计入审计债务，不报覆盖 error

### Requirement: 声明覆盖审计 CLI

系统 SHALL 提供 `node scripts/tide-audit-acceptance.mjs [--root <dir>] [--blueprint <id>] [--json] [--limit N]`，输出 `story-acceptance-audit/1`：场景声明总数/已声明/缺失/覆盖率、完整覆盖故事数、change 有/无声明数、open 门禁失败数、归档缺声明债务与缺失故事清单。

#### Scenario: 审计输出与 O11 声明收口

- **WHEN** 运行审计 CLI 并检查 `long-term-collaboration` 蓝图
- **THEN** 返回 `story-acceptance-audit/1` 汇总与缺声明故事；`us-collab-metrics-regression` 的 2 条场景全部声明且 `fullyDeclared=true`；归档缺声明债务显式可见

### Requirement: 看板声明覆盖读面

`buildBoard` MUST 读取本地 change 的 `acceptance.yaml` 声明并传给 `boardDocument`；board MUST 输出 `acceptance` 汇总与每故事 `scenarioCoverage{total,declared,missing}`（无声明时 `available=false`/`null`，不伪造 0）。`GET /api/tide/stories` MUST 透传二者；`observability.html#bdd-acceptance` MUST 展示覆盖率与缺声明故事清单。声明覆盖率与执行证据覆盖率分开显示；CI raw 证据继续由 Tide 侧 `verify-evidence-map/1` 受管映射消费。

#### Scenario: 看板声明覆盖读面

- **WHEN** 请求 `GET /api/tide/stories` 或打开 `observability.html`
- **THEN** 响应含 `acceptance` 汇总与每故事 `scenarioCoverage`，看板显示场景声明覆盖率、完整覆盖故事、缺声明数与缺声明故事表；读不到声明时显示明确错误而非 0%
