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

### Requirement: 能力必须承载工具面，才谈得上替代包内嵌 MCP

能力 MUST 在 `manifest.mcpServers` 里声明它实际供给的工具面（`registryName` + `allowTools`）。
`mcpServers` 为空的能力 MUST NOT 被当作"工具面已下沉"的依据——那种能力只有纪律卡，
方案包必须继续保留自己的 `mcpServers`。据此 `erp-ledger-core` 从 1.0.0（`mcpServers: []`，
只有 `erp-ledger-discipline` 一张卡）升到 1.0.1（`fd-erp-ledger-mcp` + 32 件 `allowTools`，
与 pack `0tTprnlfj0d13u9QNgnKOA` 的 `allowTools` 逐条一致）。

#### Scenario: A5 能力声明 32 件账本工具面

- **WHEN** 查 `GET /api/abilities/erp-ledger-core`
- **THEN** 版本为 1.0.1、`stableVersion` 为 1.0.1，`manifest.mcpServers[0].registryName` 为 `fd-erp-ledger-mcp` 且 `allowTools` 为 32 件

### Requirement: 缺口不得用引用掩盖

方案包的工具面若无法被任何现存能力覆盖（同名 server 且工具超集），MUST 报为缺口并列出未覆盖的 server，
MUST NOT 挂一个只部分覆盖或不相干的能力充数。缺口是"还没有这个能力"，加引用是自欺。

#### Scenario: A6 两个能力缺口被如实列出

- **WHEN** 以工具面覆盖判据（`scripts/derive-ability-refs.py`）扫描 `erp` 域 18 个非供给包
- **THEN** 14 个包判定可挂 `erp-ledger-core@^1`；`erp-teamforge` 两包（`fleet-architect` + `actions`）与 `erp-warehouse-dist` 两包（`fd-erp-ledger-mcp` + `fd-info`）判为缺口、不写引用；域级 R1 剩 4 条

### Requirement: deprecated 只能有一个出处

`ability show` / `list` 返回的 `deprecated` MUST 由版本生命周期关系派生（非 `active` 即 deprecated），
MUST NOT 与同一返回里的 `lifecycle` 字段互相矛盾；版本 metadata 上的旧 `deprecated` 列只作兼容信号参与 OR。

#### Scenario: A7 生命周期关系驱动 deprecated

- **WHEN** `store.setVersionLifecycle({status: "deprecated", replacedBy: {abilityId, version}})` 之后读 `store.getAbility(id)` 与 `store.listAbilities()`
- **THEN** 两处的 `deprecated` 均为 `true`、`lifecycle` 为 `deprecated`、`replacedBy` 指向正主；`active` 能力两处均为 `false/active`（由 `node --test lib/ability-store.test.js` 覆盖）
