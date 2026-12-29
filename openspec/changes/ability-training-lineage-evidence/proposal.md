---
lane: fix
stories:
  - us-ability-training-lineage
---

# Change: ability-training-lineage-evidence

## Why

`product-blueprints/ability-training.yaml` 的 `us-ability-training-lineage` 已经由上游 `zhiyantai-internal` v24 训练数据基础设施与 FACET `lib/ability-store.js` 实现：`packs.ability_versions` 发布不可变版本，`packs.ability_relations` 只追加谱系边（`split`/`merge`/`rename`/`replace`/`deprecate`），`packs.ability_spawn_executions` 记录实际挂载的 ability 版本/digest 与归因；训练导出再按不可变版本与谱系家族（弱连通分量）聚合。

但蓝图 v1 只登记了故事与验收文本，没有活跃 change、`acceptance.yaml` 与可复跑证据；其中 lineage-1 的验收文案把「历史 pilot 样本保留」写得像存在历史训练行，而真实 v24 产物里 `commercial-analysis-pilot@0.1.0` 只有不可变发布快照与谱系边、没有训练行（无样本时不伪造），需要用真实证据校准口径并补齐双侧登记。

## Stories

- `us-ability-training-lineage` — 作为 r-ability-author，希望每次能力发布保留不可变版本与 append-only 谱系，每次 spawn 记录实际挂载的 ability 版本/digest 与运行快照，训练导出按不可变版本与谱系家族归因且多能力 spawn 不冒充单能力，以便能力定义快速迭代时不篡改历史样本。

## What Changes

1. 新增只读探针 `scripts/test-ability-training-stories.mjs` 的 lineage 两个场景：
   - `acc-ability-training-lineage-1`：读 v24 真实 `ability_lineage.jsonl`/`ability_snapshots.jsonl`/`training_rows.jsonl`，校验 4 条唯一 relation_id 的边（3 split + 1 deprecate）、pilot@0.1.0 不可变快照保留 deprecated=true，9 条训练行按不可变 ability@version 与快照 digest 对应且无伪造 pilot 历史行；同时运行本仓 `lib/ability-store.test.js` 的 append-only 谱系单测验证重复登记返回 `unchanged=true` 且不覆盖旧边。
   - `acc-ability-training-lineage-2`：校验 v24 `ability_attribution.scope_counts` = 25 单能力 + 1 多能力；多能力 spawn 标为 `multi_ability_unattributed/attributable=false`、`primary_ability=null`，不进 `training_rows`；`by_ability_lineage_family` 中 commercial 家族只计 21 个唯一 spawn，小于版本逐项合计 22，且 `single_ability_tier_counts` 合计 25（总 26）。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明；新增 `specs/ability-training-lineage-evidence/spec.md` 与 `tasks.md`。
3. `product-blueprints/ability-training.yaml`：校准 lineage-1 文案为「pilot@0.1.0 不可变快照保留 deprecated=true、无历史样本时不伪造训练行」；为 `us-ability-training-lineage` 的 `links.changes` 追加本 change；version 1→2、updated 2026-12-29、追加 history v2；故事 `status` 保持 `draft`。

## 判据口径（2026-12-29 实测）

- `node scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-1` → pass（exit 0）：v24 lineage=4（relation_id 唯一，3 split + 1 deprecate），pilot@0.1.0 快照 digest `e962df91e5f3…` deprecated=true；9 条 training_rows 全部匹配不可变快照 digest、无 `commercial-analysis-pilot` 行；`node --test --test-name-pattern "ability lineage relations are append-only" lib/ability-store.test.js` pass 1。
- `node scripts/test-ability-training-stories.mjs --story us-ability-training-lineage --scenario acc-ability-training-lineage-2` → pass（exit 0）：scope_counts single=25 / multi=1；多能力 spawn `83cf66b4…` abilities=company@1.0.0+research@1.0.0，scope=`multi_ability_unattributed`、attributable=false、primary_ability=null，未进 training_rows（9/9 `single_ability=true`）；family commercial 去重计 21 < 逐版本合计 22，members=4、roots=pilot@0.1.0；single_ability 细分=25 / 总=26。

## Non-goals

- 不改 `zhiyantai-internal` 上游代码或 FACET 能力注册内核；不写 `packs`/`bench_obs` 表（探针只读 + 临时 sqlite 单测）。
- 不伪造 pilot@0.1.0 历史训练行，不把谱系家族解释为各版本定义等价。
- 不把故事 `status` 手改为 `verified`；verified 由 Tide gate/verdict 依据场景证据判定。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（新增 lineage 探针）。
- 文档/规格：`openspec/changes/ability-training-lineage-evidence/*`、`product-blueprints/ability-training.yaml`（文案校准 + links + version 1→2 + history v2）。