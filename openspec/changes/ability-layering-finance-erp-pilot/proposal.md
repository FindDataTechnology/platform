---
stories: [us-ability-layering-finance-erp-pilot]
---

# ability-layering-finance-erp-pilot — 金融/ERP 域第一个真实迁移：方案只声明能力引用

## Stories

- `us-ability-layering-finance-erp-pilot` — `fleet-packs/erp/erp-order-to-cash-fleet` 从"自己代表账本能力"改为"声明 `abilityRefs: erp-ledger-core@^1`"，仓库校验器通过、分层闸该包零违规；同时把误发的重复能力 `erp-ledger` 用 lifecycle 指向 `erp-ledger-core`（`product-blueprints/ability-layer.yaml` v10）

## 为什么

`ability-pack-layering-gate` 只立了判据，没动任何真实包。判据要能长期用，必须先在一个真实域上跑通一遍，把"声明引用"这件事的真实代价摸出来——
否则判据只是纸面规则。选 ERP 的理由是结构最干净：18 个编排型包 + 1 个被它们共同需要的账本能力 `erp-ledger-core`，
不需要先拆包就能验证"方案只声明、能力在 Ability 层"。

## 做什么

1. **方案包声明引用**：`erp-order-to-cash-fleet/manifest.json` 增加 `abilityRefs: ["erp-ledger-core@^1"]`，走仓库既有 `lib/pack-manifest.js` 校验（`abilityRefs` 字段本来就实现了，不是新造）。
2. **保留工具面**：不删 pack 的 `mcpServers`——`lib/ability-context.js:79-85` 目前只把 ability 的 `mcpServers` 渲染成依赖声明（"是否挂载由宿主决定"），拆了会断工具面。
3. **重复能力回收**：我误发的 `erp-ledger@1.0.0` 用 `facet ability lifecycle --status deprecated --replaced-by erp-ledger-core@1.0.0` 指向正主，两个 id 不再同时可用。
4. **域基线留痕**：`scripts/pack-fixture-from-fleet.py` 把 on-disk pack 转成分层闸 fixture（带 provenance 快照），域级数字进证据：19 pack / solution 18 / ability 1 / R1 18→17。
5. **迁移完成判据工具化**：闸新增 `--expect-clean <pack>`，一个包是否迁移到位由它判，而不是靠人说。

## 不做什么

- 不拆 17 个未迁移编排包的 skills（R3 收敛要等宿主代挂做好）；
- 不实现"宿主按 ability 声明代挂 MCP"（是 ability-layer 的新能力，另立故事）；
- 不改注册表 pack 定义（注册表与 fleet-packs 不是同一份数据，线上行为此刻不变）。
