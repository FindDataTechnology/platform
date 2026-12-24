---
story: none
story_exempt_reason: "纯观测基建：Facet 指标本体（实体/指标/派生关系/层覆盖/缺口）与 collector 覆盖率校验，不直接交付终端产品故事"
---

# Proposal: facet-metrics-ontology — 各类指标的机器可读本体 + collector 覆盖率强制校验

- 现状：指标散在三处互不引用——`lib/facet-metrics.js` host 8 项、`lib/eval-baseline.js` tide 13 项、`lib/tide-retro.js` retro 12 项；单位/方向无统一声明，无实体/粒度/来源/公式/派生关系。
- 方案：`lib/facet-metric-ontology.js`（schema `facet-metric-ontology/v1`）：4 个实体（host / tide_ledger / tide_session_closing / blueprint_progress）、33 个指标（L0 8、L2 13、L3 12 已声明未接线）、10 条关系（derived_from / refines / measures）、4 条缺口（L1 platform、L4 outcome、L3 未接线）；`validateOntology` 结构校验 + `ontologyCoverage` 校验「collector 产出的每个 metric 必须在 ontology 声明，且 wired 声明必须被产出」；`facet metrics ontology [--json] [--layer]`。
- 测试：`node --test lib/facet-metric-ontology.test.mjs lib/facet-tide-collector.test.mjs facet/cli/metrics-commands.test.mjs` 16 pass（含负例：重复 id/未知层/非法方向/未知实体/关系指向未声明指标/未声明产出指标/缺失 wired 指标）。
