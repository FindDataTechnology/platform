# ability-layering-pilot Specification

## Purpose

把「方案只声明能力引用」在一个真实域上跑通一遍，并把这次跑通暴露出来的顺序约束写成规则：
能力自带的工具面在宿主代挂之前不能替代 pack 自己的 `mcpServers`；重复的能力不许两身并存；
一个包「迁移到位」由可执行的判据回答，而不是由人宣布。

## ADDED Requirements

### Requirement: 迁移必须先声明引用，不得先拆工具面

方案包 MUST 以 `manifest.abilityRefs`（字符串或 `{id, range, channel}` 对象）声明它挂的能力；
该字段 MUST 通过仓库既有 `validatePackManifest` 校验（`errors` 为空）。
在宿主尚未实现「按 ability 声明的 `mcpServers` 代挂工具面」之前，迁移 MUST NOT 删除 pack 自身的 `mcpServers`：
`lib/ability-context.js` 只把 ability 的 `mcpServers` 渲染为依赖声明（"是否挂载由宿主决定"），删除即断工具面。

#### Scenario: A1 方案包声明 abilityRefs 且校验器通过

- **WHEN** `erp/erp-order-to-cash-fleet/manifest.json` 增加 `abilityRefs: ["erp-ledger-core@^1"]`，并用 `validatePackManifest` 校验
- **THEN** 校验结果 `errors` 为空；该 manifest 仍保留 `mcpServers: [fd-erp-ledger-mcp]`，工具面未被移除

### Requirement: 重复能力必须用生命周期指向正主，不得两身并存

同一能力若被重复发布成两个 id，MUST 用 `facet ability lifecycle <id> --version <v> --status deprecated --replaced-by <正主>@<v>`
把重复件标为 `deprecated` 并指向正主；MUST NOT 通过改 manifest 或删版本掩盖（版本不可变）。

#### Scenario: A2 误发重复件被 lifecycle 指向正主

- **WHEN** 注册表同时存在 `erp-ledger@1.0.0`（误发，与账本能力同义）与 `erp-ledger-core@1.0.0`（`domains.json` 声明的正主）
- **THEN** `erp-ledger@1.0.0` 被标 `deprecated` 且 `replacedBy = erp-ledger-core@1.0.0`，并留下 relationId 可追溯；`erp-ledger-core` 保持可用

### Requirement: 迁移到位由可执行判据回答

分层闸 MUST 支持 `--expect-clean <pack 名>`：命中该 pack 的任何违规即非零退出，零违规才退出 0。
一个域的迁移进度 MUST 以「该域 pack 总数 / 分类分布 / R1 违规数」三个数字报告，不得以"已开始迁移"之类表述替代。

#### Scenario: A3 已迁移包零违规、未迁移包仍红

- **WHEN** 以快照 `tests/fixtures/pack-ability-layering/fleet-erp-2027-01-01.json`（19 个 pack，solution 18 / ability 1）跑闸
- **THEN** `--expect-clean "ERP 订单到收款团队"` 零违规、退出 0；`--expect-clean "ERP 计费规则与费用团队"` 报 R1 违规、退出非零；域级结果为 R1 17 条（迁移前 18 条）

### Requirement: 快照必须可溯源

域级 fixture MUST 带 provenance（来源仓库、路径、提交、生成脚本），MUST 由脚本从 on-disk pack 生成，
不得手写；快照与线上注册表数据 MUST 明确区分（注册表 pack 不在快照内）。

#### Scenario: A4 快照带来源且由脚本生成

- **WHEN** 打开 `tests/fixtures/pack-ability-layering/fleet-erp-2027-01-01.json`
- **THEN** 顶层含 `provenance.source_repo / source_path / source_commit / generated_by`，且 `packs` 数与 `--fleet-dir` 扫描结果一致（19）
