# ability-training-lineage-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-lineage` 两条验收场景的证据口径：ability 版本不可变、append-only 谱系可追踪、spawn 挂载快照与多能力归因不冒充单能力。证据以 v24 真实训练导出落盘产物与 `lib/ability-store.test.js` 临时 sqlite 单测为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: acc-ability-training-lineage-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-1` SHALL 只读核验不可变发布快照、append-only 谱系边与训练行版本/digest 可追溯。

#### Scenario: pilot@0.1.0 经 3 条 split 与 1 条 deprecate 保留不可变快照且训练行不伪造历史样本

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-lineage.acc-ability-training-lineage-1`：v24 谱系边=4 且 relation_id 唯一（3 split → company/research/store@1.0.0 + 1 deprecate，to=null）；pilot@0.1.0 不可变快照保留且 `deprecated=true`、digest 与谱系边 from.digest 一致；9 条 training_rows 的 `ability.ability_id@version` 与 digest 均对得上快照且无 `commercial-analysis-pilot` 伪造行；`node --test --test-name-pattern "ability lineage relations are append-only" lib/ability-store.test.js` 通过（重复登记返回 `unchanged=true`、不覆盖旧边）

### Requirement: acc-ability-training-lineage-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-2` SHALL 只读核验多能力 spawn 显式不可归属、不进入单能力训练行且家族聚合只计一次。

#### Scenario: 多能力 spawn 标 multi_ability_unattributed、不进 training_rows，家族计数去重

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-lineage.acc-ability-training-lineage-2`：v24 `ability_attribution.scope_counts` 为 single=25 / multi=1；唯一多能力 spawn `83cf66b4…` 挂载 company@1.0.0+research@1.0.0，`ability_attribution.scope=multi_ability_unattributed`、`attributable=false`、`primary_ability=null`，其 spawn_execution_id 不在 training_rows 中（9/9 `single_ability=true`）；commercial 家族在 `ability_lineage_family_counts` 去重计 21（< 逐版本合计 22），members=4、roots=pilot@0.1.0；`single_ability_tier_counts` 合计 25（总 tier_counts 26）

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/ability-training-lineage-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-lineage` MUST 在 `links.changes` 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-lineage-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `ability-training-lineage-evidence: 2 scenario declaration(s) valid`（exit 0），后者 strict 通过（version 2）且故事 `status` 仍为 `draft`