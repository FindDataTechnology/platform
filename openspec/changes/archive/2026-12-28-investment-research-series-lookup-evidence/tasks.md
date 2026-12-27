# Tasks: investment-research-series-lookup-evidence

## 1. 实现

- [x] 1.1 [implement / tide-implementer] 在 `scripts/test-investment-research-stories.mjs` 为 `us-inv-series-lookup` 新增 `acc-inv-series-1` / `acc-inv-series-2` 两条场景判据（domains.json 与 market-catalog.json 真实载荷结构断言 + 三示例系列 indicator/source/rows/latest 12 项逐项比对 + 回执互证与负例自证），在 `acceptance.yaml` 登记 2 条场景声明，并在 `product-blueprints/investment-research.yaml` 的 `us-inv-series-lookup` 登记 `links.changes`（版本 5→6，status 保持 ready，不手改 verified）；验证：`node scripts/check-story-acceptance-decl.mjs investment-research-series-lookup-evidence` → `2 scenario declaration(s) valid`

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑声明校验与两条场景判据：`node scripts/check-story-acceptance-decl.mjs investment-research-series-lookup-evidence` → `2 scenario declaration(s) valid`；`node scripts/test-investment-research-stories.mjs --story us-inv-series-lookup --scenario acc-inv-series-1` → pass（exit 0）；`node scripts/test-investment-research-stories.mjs --story us-inv-series-lookup --scenario acc-inv-series-2` → pass（exit 0）；`node scripts/test-investment-research-stories.mjs --all` 6 条全绿；`openspec validate investment-research-series-lookup-evidence --strict` 通过并归档，主 spec 合并到 `openspec/specs/investment-research-series-lookup-evidence/spec.md`