# 任务：add-bench-ontology-event-awareness

- [x] 1.1 知验台本体说明 + 事件契约模块：`docs/bench-ontology-guide.md`、`lib/bench-ontology-event-contract.js`（`BENCH_EVENT_CONTRACT` + `validateOntologyEventContract`）、`scripts/test-bench-ontology-guide.mjs`
  - 契约四要素：`event_kind="event"`、`event_types` 闭集（非空字符串数组，值来自域模板）、`write_gate` 规则（event_type ∈ event_types；occurred_at 必填 ISO-8601；ends_at 可选 ≥ occurred_at；external_key 前缀 `event:<event_type>:`）、`participant_relation_kinds` 含 `actor_of` 与 `affects`
  - 单测：正例齐全；负例（缺 event_types / 缺 write_gate / participant_relation_kinds 缺 affects）各返回结构化错误
- [x] 1.2 bench 声明块接入 `ontology` 子块校验：`lib/pack-bench.js`（`validateBench` 调 `validateOntologyEventContract`）+ `scripts/test-pack-bench.mjs`
  - 缺任一项 → `code = bench_ontology_event_layer_missing`，`path = bench.ontology.<字段>`，文本含「缺事件层」与缺失字段
  - 只写实体与关系、没提事件层的本体说明被拒；既有不含 ontology 的 bench 声明不回归
- [x] 1.3 Builder 认知面接线 + 建队校验复用：`docs/fleet-templates/team-builder-fleet.seed.json`（团队架构师 / 蓝图构造师岗 persona 引用 `docs/bench-ontology-guide.md` 并写明事件层要求 + i18n 同步）、`docs/fleet-architect.seed.json`、`docs/blueprint-architect.seed.json`、`server/fleet-template.js`、`server/blueprint-author.js`
  - 团队规格校验与 `blueprint_validate` 复用同一 `validateBench`（禁第二套）
  - 测试：种子引用断言 + 蓝图草稿 bench 缺事件层时 `blueprint_validate` 返回结构化错误
- [x] 2.1 验证：`openspec validate add-bench-ontology-event-awareness --strict` + `node --test scripts/test-bench-ontology-guide.mjs scripts/test-pack-bench.mjs scripts/test-builder-structure-convergence.mjs scripts/test-official-starter-teams.mjs`

> 2026-12-24 特殊处置 fix 车道收口：1.1 取 drive/add-bench-ontology-event-awareness 交付（`scripts/test-bench-ontology-guide.mjs` 18→22 测试）；1.2 补实施 `lib/pack-bench.js` ontology 子块（`validateOntologyEventContract` 单真源，`scripts/test-pack-bench.mjs` 27→35 测试）；1.3 补实施三份 Builder 种子（persona + i18n.en + member note）+ `server/fleet-template.js` / `server/blueprint-validate.js` 复用同一 `validateBench`（蓝图/团队规格 bench 缺事件层 → `bench_ontology_event_layer_missing` 指名 `bench.ontology.<字段>`）。验收：`openspec validate --strict` 过 + 四件测试 74/74 绿 + 邻接 10 套件 104/104 绿。
