# ability-decision-model Specification

## Purpose
ADM（Ability Decision Model）把每次能力装配固化成可追溯的 `adm-decision/1` 决策记录，并从 work
台账的决策、结算 evidence 与 ledger 事实投影出带质检门的 `adm-dataset/1` 训练数据集；同时在
规则内核默认路径之上以可回退的 sidecar 选项打分器接入：`FACET_ADM=shadow` 时只记录 proposal
不改变生效快照，`FACET_ADM=enforce` 时仅接受通过 required / 依赖闭包 / 权限 / 预算 / 可选
上限硬约束的 proposal，任何异常或违反约束都回退规则快照并记录 `fallback.reason`。

## Requirements

### Requirement: work declare 自动装配后写一条可验证的 adm-decision/1 决策记录

work 命令行 SHALL 在通过 `facet work declare --goal … --role …` 自动装配 `capabilitySet` 的
声明事务提交后，向 work book 追加一条 `kind=decision` 的 `adm-decision/1` 记录；记录 MUST 含
`state`（goal / goalHash / role / budget）、`registry.registryDigest` 与 `decision.snapshotDigest`，
且 MUST 通过 `validateAdmDecisionRecord`。同一 task 在相同 snapshot 与 registry 上重放声明 MUST
幂等返回既有记录而不追加重复行；`registryDigestOf` MUST 在任一 atom 的 summary、triggers、
roles、permissions、cost 改动时产生不同 digest。

#### Scenario: declare 产物写入 kind=decision 且重放幂等

- **GIVEN** 一张经 `facet work declare --goal … --role planner` 自动装配 `capabilitySet` 的 run card
- **WHEN** 声明事务提交后读取 work store 的 `decision` 记录，并重放同一 task 声明
- **THEN** 存在且仅存在一条 `adm-decision/1` 记录，`state.goal/role/goalHash` 齐备，
  `registry.registryDigest` 等于 `registryDigestOf` 的 digest，`decision.snapshotDigest`
  等于声明的 `capabilitySet.digest`；重放返回 `deduped=true, persisted=false` 且记录数仍为 1；
  `registryDigestOf` 对 summary/triggers/roles/permissions/cost 任一改动均改变

### Requirement: work 台账投影出带质检门的 adm-dataset/1 数据集包

`facet adm dataset build` SHALL 从 work store 中带 decision 与 settlement evidence 的卡按
`--since/--until/--domain` 过滤并投影出 `adm-dataset/1` 的 `manifest.json` 与 `examples.jsonl`，
manifest MUST 含 `datasetDigest`、`counts`、`splits`、`distribution` 与 `registryDigests`。
样本的 `verifyCapabilitySetSnapshot` 不 ok 或 snapshot digest 与 decision 不匹配时 MUST 被剔除并
计入 rejected counts/reasons，不得静默进入样本；质检门 G1–G4 任一不过时命令 MUST 非零退出、
返回 `ADM_DATASET_GATE_FAILED` 且 MUST NOT 写出数据集包。

#### Scenario: since 窗口产出 manifest + examples 且坏样本被剔除计数

- **GIVEN** 一批通过真实 declare 产生 `adm-decision/1` 并带 settlement evidence/ledger 的卡
- **WHEN** 执行 `facet adm dataset build --root … --out … --since … --json`（及含坏样本的批次）
- **THEN** 退出 0 产出 `manifest.json` + `examples.jsonl`：manifest 含 datasetDigest、counts、
  splits、distribution、registryDigests，`--since` 窗口外的 decision 不在样本中；verify 不 ok
  与 digest 不匹配的样本被剔除并分别在 rejectedReasons 计数；G1/G2/G3/G4 任一不过时
  非零退出且输出目录不存在

### Requirement: shadow 模式只打分不生效，规则快照逐字节不变

在 `FACET_ADM=shadow` 且 ADM sidecar 返回合法 `adm-proposal/1` proposal 时，任意 resolve 调用点
经 `resolveAssembly` / `resolveProfileAssembly` 装配 MUST 返回与 `FACET_ADM=off` 逐字节相同的规则
快照；`adm-decision/1` 记录 MUST 记 `decision.mode="rule"` 且 `admProposal` 非空、`fallback=null`。
sidecar 超时、响应非法或 proposal 违反约束时 MUST 记录对应 `fallback.reason`
（`timeout` / `invalid_proposal` / `constraint_violation`）、返回规则快照且 MUST NOT 阻断 declare。

#### Scenario: shadow 合法 proposal 不改变生效快照且被记录

- **GIVEN** `FACET_ADM=shadow` 且 ADM sidecar 返回合法 proposal
- **WHEN** 5 个 resolve 调用点之一装配（真实 `facet work declare --goal --role` 或
  `facet capability resolve`）
- **THEN** 生效快照仍是规则快照（与 `FACET_ADM=off` 逐字节相同）；decision 记录
  `decision.mode="rule"` 且 `admProposal` 非空；超时 / 非法 / 违反约束时 `fallback.reason`
  被记录且返回规则快照，不阻断 declare

### Requirement: enforce 模式拒绝违反硬约束的 proposal 并回退规则快照

在 `FACET_ADM=enforce` 且 proposal 违反 required / 依赖闭包 / 权限 / 预算 / 可选上限之一时，
装配 MUST 拒绝 proposal、回退规则快照并记 `fallback.reason="constraint_violation"`（含对应
violation code），MUST NOT 返回包含越界原子的快照。

#### Scenario: enforce 违反任一约束即拒绝回退

- **GIVEN** `FACET_ADM=enforce` 且 proposal 违反 required / 依赖闭包 / 权限 / 预算 / 可选上限之一
- **WHEN** 装配
- **THEN** 拒绝 proposal 回退规则快照并记 `fallback.reason="constraint_violation"`，不返回
  越界快照

### Requirement: 适配器记录绑定 registryDigest 并支持灰度推进与回滚

`facet adm adapter register` SHALL 记录带 `baseModel`、`datasetDigest`、`registryDigest`、`eval` report
与 gate 结果的适配器记录；未过 eval gate 的记录 MUST 保持 `status=candidate` 且 MUST NOT 移动 active
指针。`facet adm adapter promote --id … --stage shadow|canary|active` SHALL 仅允许已过 eval gate 的
适配器按 `candidate→shadow→canary→active` 逐级迁移，每次迁移 MUST 追加 `adm-adapter-audit/1` 审计，
且只有 active 迁移推进 active 指针。`facet adm adapter rollback` SHALL 将 active 指针指回旧适配器、
保留新旧适配器记录并追加 rollback 审计。

#### Scenario: 候选适配器逐级 promote 并写审计，rollback 恢复旧适配器

- **GIVEN** 已过 eval gate 的候选适配器记录（含 baseModel / datasetDigest / registryDigest / eval report）
- **WHEN** 执行 `facet adm adapter promote --id … --stage shadow|canary|active` 与 `facet adm adapter rollback`
- **THEN** 状态按 candidate→shadow→canary→active 迁移并写审计；回滚后 active 指针指回旧适配器
  且旧适配器保留

### Requirement: registryDigest 不在训练覆盖内时禁止 promote 到 active

适配器训练覆盖（`registryDigest` / `coveredRegistryDigests`）不包含当前注册表的 `registryDigest` 时，
`facet adm adapter promote --stage active` MUST 以 `ADM_ADAPTER_REGISTRY_UNCOVERED` 拒绝，并 MUST NOT
改变适配器状态、active 指针或写迁移审计；覆盖当前 `registryDigest` 的适配器 SHALL 可正常推进到 active。

#### Scenario: 越界 registryDigest 的适配器被拒绝 promote 到 active

- **GIVEN** 适配器的训练 registryDigest 不在当前注册表 registryDigest 覆盖内且状态已到 canary
- **WHEN** 执行 `facet adm adapter promote --id … --stage active`
- **THEN** 命令非零退出并返回 `ADM_ADAPTER_REGISTRY_UNCOVERED`；适配器保持 canary、active 指针与审计不变
