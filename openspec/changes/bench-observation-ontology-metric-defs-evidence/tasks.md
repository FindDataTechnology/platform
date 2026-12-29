# Tasks

## 1. 定义口径层、alias 解析与统一观测读面

- [x] 1.1 新增 `lib/bench-obs-definition-trace.js`：`explainDefinition`（unit/population/numerator/denominator.description/exclusions/null_policy/dimensions/owner/version/aliases 校验与投影，缺字段具名 gap）、`buildDefinitionIndex` / `resolveDefinitionRef`（canonical id + alias 唯一解析，重复 id / 歧义 alias / alias 遮蔽 canonical id 均 fail-closed）、`explainSnapshotWithDefinition`（快照 + 定义联合解释，排除项 / 分母构成 / null_policy / definition_version / digest 同返，缺定义或版本不符 `explainable=false`）
- [x] 1.2 扩展 `facet/tide-overview-routes.js` 的 `summarizeObservation` 与 `GET /api/tide/observation`：`definitions[]` 返回 `exclusions` / `denominator` / `null_policy` / `owner` / `aliases` / `dimensions` / `definition_version` / `catalog_digest` / `explainable`；逐日行返回 `definition_versions` / `catalog_digests`；定义未发布、口径不全或 version/digest 不一致时 `ok=false`、`caliber_complete=false` 并列具名 `gaps`；路由传 `catalogDigest = defsBody.digest`
- [x] 1.3 新增 `scripts/bench-obs-definition-trace.test.mjs`（7 条单测：口径投影、缺字段 fail-closed、alias 唯一解析与冲突、联合解释、裸快照不算完成、no_denominator 诚实空值）
- [x] 1.4 更新 `facet/tide-observation-route.test.mjs`（6 条：summarize 口径投影与逐日 definition_versions、口径缺失/版本或 digest 不符 fail-closed、路由返回 exclusions/denominator/definition_version 与 catalog_digest）

## 2. 场景证据与声明

- [x] 2.1 扩展 `scripts/test-bench-obs-stories.mjs` 新增 `us-bench-obs-ontology-metric-defs.acc-bench-obs-defs-1` 只读探针：最新 release digest 与 payload 重算一致 + 定义口径齐全；`obs_catalog_releases` `(catalog_release_id, digest)` 主键/唯一约束 + 0 重复组 + 各 catalog 最新 release digest 重算一致；活跃快照带 definition_id/version/catalog_digest 且对得上 release payload、无多口径定义；旧 ID alias 唯一解析与歧义 alias fail-closed；alias 上 0 快照、canonical 有活跃快照
- [x] 2.2 扩展 `scripts/test-bench-obs-stories.mjs` 新增 `us-bench-obs-ontology-metric-defs.acc-bench-obs-defs-2` 只读探针：`retro.gate_pass_code` 排除项 + 空值策略 + 分母构成；30 天快照联合解释；no_denominator 全 null + 具名 gap；真实 kernel payload 经 `summarizeObservation` 投影 `caliber_complete=true` 与逐日 `definition_versions`；反证去掉定义后 `ok=false` + `definition_not_published`
- [x] 2.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明覆盖故事全部 2 条 Given/When/Then 场景
- [x] 2.4 新增 `specs/bench-observation-ontology-metric-defs-evidence/spec.md` 规格增量与本 `tasks.md`
- [x] 2.5 `product-blueprints/bench-observation.yaml`：`us-bench-obs-ontology-metric-defs.links.changes` 追加 `bench-observation-ontology-metric-defs-evidence`，version 3→4、updated 2026-12-29、追加 history v4（故事正文、验收文本与 `status: draft` 不变）

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-1` → pass（exit 0）：release=pack-observation-v2 digest=9412259bbdd3… payload 重算一致、35/35 定义口径齐全 · releases=8 唯一约束=在 重复组=0 · 活跃快照组=228 缺字段=0 未知digest=0 不在release=0 版本不符=0 多口径定义=0 · 唯一解析 alias=62/63，歧义 alias=1（forced_closed_cards）已 fail-closed 拒绝 · gate_pass_code→retro.gate_pass_code@v1 / done_cards→tide.done_cards@v1 / sessions_per_done→tide.sessions_per_done_card@v1 · alias 上快照=0 canonical 快照=31/31/33
- [x] 3.2 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-2` → pass（exit 0）：retro.gate_pass_code@v1 exclusions=[gate_infra_red,no_eligible_gate]，分母构成 `gate_total - gate_infra_red…`，null_policy `gate_total - gate_infra_red <= 0`；快照 30/30 可同时解释（排除项+分母构成+definition_version=1+digest 一致）· no_denominator=13 全 null + gap=no_eligible_gate · FACET 读面 caliber_complete=true（逐日 definition_versions 在）· 反证去掉定义 → ok=false gap=definition_not_published
- [x] 3.3 `node --test scripts/bench-obs-definition-trace.test.mjs facet/tide-observation-route.test.mjs` → tests 13 / pass 13 / fail 0
- [x] 3.4 `./node_modules/.bin/biome check lib/bench-obs-definition-trace.js facet/tide-overview-routes.js facet/tide-observation-route.test.mjs scripts/bench-obs-definition-trace.test.mjs scripts/test-bench-obs-stories.mjs` → clean（exit 0）
- [x] 3.5 `node scripts/check-story-acceptance-decl.mjs bench-observation-ontology-metric-defs-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 3.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench-observation.yaml` → `OK — 5 story(ies), version 4` / strict 通过（exit 0）
- [x] 3.7 `openspec validate bench-observation-ontology-metric-defs-evidence --strict` → valid（exit 0）
- [x] 3.8 `node scripts/openspec-ensure-purpose.mjs --root . --change bench-observation-ontology-metric-defs-evidence` → 已具备 Purpose（exit 0）
- [x] 3.9 `node --test facet/tide-observation-route.test.mjs scripts/bench-obs-definition-trace.test.mjs scripts/bench-obs-trace.test.mjs` + 只读复核既有 fact-1/fact-2 探针 → 全通过
- [x] 3.10 `git diff --check` 通过；变更摘要对象实例经 `validateObjectDocument` 校验有效

## Workflow follow-up

- 归档时把 `specs/bench-observation-ontology-metric-defs-evidence/spec.md` 合并进 `openspec/specs/bench-observation-ontology-metric-defs-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 上游风险（知验台仓范围）：`tide-observation-v2` 中 `forced_closed_cards` 同时被 `tide.forced_closed_cards` 与 `tide.batch.forced_closed_cards` 声明，消费层已 fail-closed 拒收；建议知验台侧种子目录去重后发布新 catalog release（另 `tide.observation` 域资产评审发布 UI 在 `zhiyantai-internal`，本包未改动）。
- `us-bench-obs-ontology-metric-defs` 的 `status` 保持 `draft`，本 change 不手改蓝图状态；跨仓 `add-bench-observation` 的 RELATION_CHANGE_UNKNOWN 属基线既有（本机读不到 `zhiyantai-internal@origin/main`），不在本包范围。