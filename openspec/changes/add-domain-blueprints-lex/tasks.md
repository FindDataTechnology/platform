# 任务：add-domain-blueprints-lex（识律线领域蓝图产线）

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。
> 每张 implement 卡 = 一个领域一份蓝图，验收固定两条机检门（strict + changes --strict）。

- [ ] 1.1 serious-text 蓝图准入（试点 v2 已在树，只复核不改内容） — **verify**: `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` + `changes --strict`
- [ ] 1.2 data-ontology 领域蓝图首版 — **verify**: `node scripts/check-product-blueprint.mjs --strict product-blueprints/data-ontology.yaml` + `changes --strict`
- [ ] 1.3 serious-social 领域蓝图首版 — **verify**: `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-social.yaml` + `changes --strict`
- [ ] 1.4 bench 领域蓝图首版 — **verify**: `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` + `changes --strict`
- [ ] 2.1 review：六判据逐条对拍四份蓝图（重点：断言带出处 / out_of_scope 诚实），产出 `notes/2026-12-12-six-criteria-review.md` — **verify**: 该 note 存在且含六判据结论
- [ ] 3.1 verify：最终树上复跑全量 strict + changes --strict — **verify**: 两条命令 rc=0
