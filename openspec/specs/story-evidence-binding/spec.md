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
