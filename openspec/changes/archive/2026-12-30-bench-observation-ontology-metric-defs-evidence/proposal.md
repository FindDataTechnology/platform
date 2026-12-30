---
lane: fix
stories:
  - us-bench-obs-ontology-metric-defs
---

# Change: bench-observation-ontology-metric-defs-evidence

## Why

`product-blueprints/bench-observation.yaml` 的 `us-bench-obs-ontology-metric-defs`（在知验台域资产中定义并发布指标/检查，消费者绑定同一份 catalog release）运行时内核已由知验台仓 `zhiyantai-internal` 承载：`obs_catalog_releases` 以 `(catalog_release_id, digest)` 主键保证不可变发布与同 digest 幂等，`obs_metric_snapshots` 携带 `definition_id/definition_version/catalog_digest`，`tide-observation-v2` 等 catalog 定义含 `unit/population/numerator/denominator/exclusions/null_policy/dimensions/owner/version/aliases`。

但实时缺口扫描仍把该故事判为 `orphan-link`：`links.changes` 只挂着跨仓 change `add-bench-observation`（本机读不到该仓 `origin/main`，无法核对），没有活跃承载 change 与 `acceptance.yaml`。同时 FACET/Tide 消费面有两处真实缺口：

1. `facet/tide-overview-routes.js` 的 `/api/tide/observation`（`summarizeObservation`）只投影定义 `id/title/unit/version/status`，不返回排除项、分母构成、空值策略、owner、aliases 与逐日 `definition_version`，且定义缺失或口径不全时仍返回 `ok: true`——仅凭快照数字无法解释口径却被当作完成。
2. 旧 ID alias（如 `gate_pass_code` → `retro.gate_pass_code`、`done_cards` → `tide.done_cards`）在消费面没有统一解析与歧义拒收；实时 `tide-observation-v2` 中 `forced_closed_cards` 同时被 `tide.forced_closed_cards` 与 `tide.batch.forced_closed_cards` 声明，需要一个 fail-closed 的解析索引避免静默双份口径。

本 change 补齐消费面的定义口径层、统一观测读面的口径返回与 fail-closed，并补两条场景的只读探针与声明；不改知验台内核仓，不把故事 `status` 手改为 verified。

## Stories

- `us-bench-obs-ontology-metric-defs` — 作为 r-domain-owner，希望在知验台域工作区用域资产维护指标/检查的单位、总体、分子分母、排除项、空值策略、维度、owner 与版本，并发布不可变 catalog release，以便公式与口径只定义一次，看板、日报与 Agent 不再各自维护一套解释。

## What Changes

1. 新增 `lib/bench-obs-definition-trace.js`：
   - `explainDefinition` 严格校验并投影 MetricDefinition 口径（unit/population/numerator/denominator.description/exclusions/null_policy/dimensions/owner/version/aliases），缺字段返回具名 gap；
   - `buildDefinitionIndex` / `resolveDefinitionRef` 建立 canonical id + alias 索引，旧 ID alias 唯一解析到 canonical 定义；重复 id、多定义争用同一 alias、alias 与 canonical id 冲突均具名报错并 fail-closed；
   - `explainSnapshotWithDefinition` 联合解释快照与定义：同时返回排除项、分母构成（定义描述 + 快照分子/分母/sample_count）、null_policy、definition_version 与 digest，并核对 definition_id/version/catalog_digest 一致；缺定义或口径不全时 `explainable=false`。
2. 扩展 `facet/tide-overview-routes.js` 的 `summarizeObservation` 与 `/api/tide/observation` 读面：`definitions[]` 返回排除项、分母构成、null_policy、owner、aliases、维度、`definition_version`、`catalog_digest`、`explainable`；逐日行返回 `definition_versions` / `catalog_digests`；任一快照定义未发布、口径不全或 version/digest 不一致时 `ok=false`、`caliber_complete=false` 并列出具名 `gaps`（按 code+definition_id+snapshot_id 去重）；路由把 `definitions({domain:"tide"}).digest` 作为 `catalogDigest` 传入。
3. 扩展 `scripts/test-bench-obs-stories.mjs` 两条只读场景探针（真实 kernel 读面 + `bench_obs` 只读事务 + `summarizeObservation` 真实 payload 投影），新增 `scripts/bench-obs-definition-trace.test.mjs` 单测与 `facet/tide-observation-route.test.mjs` 读面口径测试。
4. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（`us-bench-obs-ontology-metric-defs.acc-bench-obs-defs-1` / `acc-bench-obs-defs-2`），覆盖该故事全部 2 条 Given/When/Then 场景；新增 `specs/bench-observation-ontology-metric-defs-evidence/spec.md` 规格增量与 `tasks.md`。
5. `product-blueprints/bench-observation.yaml`：为 `us-bench-obs-ontology-metric-defs` 的 `links.changes` 追加 `bench-observation-ontology-metric-defs-evidence`，version 3→4、updated 2026-12-29 并追加 history v4；故事正文、验收文本与 `status: draft` 保持不变。

## 判据口径（2026-12-29 实测）

- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-1` → `pass ...`（exit 0）：最新 catalog release `pack-observation-v2` digest `9412259bbdd3…` 与 payload 重算一致、35/35 定义口径齐全；`obs_catalog_releases` releases=8、`(catalog_release_id, digest)` 主键在、重复组=0，各 catalog 最新 release digest 重算一致；活跃快照组 228 全部带 `definition_id/definition_version/catalog_digest`（缺字段=0、未知 digest=0、不在 release=0、版本不符=0、多口径定义=0）；tide 域 63 个 alias 中 62 个唯一解析，旧 ID `gate_pass_code→retro.gate_pass_code@v1`、`done_cards→tide.done_cards@v1`、`sessions_per_done→tide.sessions_per_done_card@v1` 且口径可解释；数据库中 alias 上快照=0，三个 canonical 定义各有 31/31/33 条活跃快照；歧义 alias `forced_closed_cards` fail-closed 拒收（`ambiguous_definition_alias`）。
- `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-2` → `pass ...`（exit 0）：`retro.gate_pass_code@v1` 声明排除项 `[gate_infra_red, no_eligible_gate]`、分母构成 `gate_total - gate_infra_red…`、null_policy `gate_total - gate_infra_red <= 0`；30 天窗口 30/30 条快照可同时解释（排除项+分母构成+`definition_version=1`+digest 一致）；13 条 `no_denominator` 全 `value=null` 且 gap=`no_eligible_gate`；真实 kernel payload 经 FACET `summarizeObservation` 投影 `caliber_complete=true`（2 项排除/分母构成/版本 1 同返，逐日 `definition_versions` 在）；反证去掉定义后 `ok=false` 且 gap=`definition_not_published`。
- `node --test scripts/bench-obs-definition-trace.test.mjs facet/tide-observation-route.test.mjs` → 13 条用例全通过；`./node_modules/.bin/biome check ...` → clean。
- `node scripts/check-story-acceptance-decl.mjs bench-observation-ontology-metric-defs-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench-observation.yaml` → strict 通过（version 4）。
- `openspec validate bench-observation-ontology-metric-defs-evidence --strict` → valid。

## Non-goals

- 不改知验台内核仓 `zhiyantai-internal`（域资产创作/评审/发布 UI、`src/bench/obs/*`、`tide-observation-v2.yaml` 种子目录）与跨仓 `add-bench-observation` 链接；域工作区提交与评审发布属上游仓路径，不在本工作树内改动。
- 不修上游 catalog 的 alias 歧义 `forced_closed_cards`（`tide.forced_closed_cards` 与 `tide.batch.forced_closed_cards` 同时声明）；本仓消费层已 fail-closed 拒收并作为具名风险记录，待知验台侧种子目录去重。
- 不改 `product-blueprints/bench-observation.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文。
- 不写 `bench_obs` 任何表、不发布新 catalog release（探针全为只读事务）；`校验 domain 资产评审发布` 以已发布 release 的不可变/幂等/内容寻址状态与既有内核契约测试为证据，不冒充域工作区 UI 的端到端回归。

## Impact

- 代码：`lib/bench-obs-definition-trace.js`（新增）、`lib/bench-obs-snapshot-trace.js`（复用不改）、`facet/tide-overview-routes.js`（`summarizeObservation` 口径投影与 fail-closed）、`facet/tide-observation-route.test.mjs`（口径与 fail-closed 测试）、`scripts/test-bench-obs-stories.mjs`（两条场景探针）、`scripts/bench-obs-definition-trace.test.mjs`（新增单测）。
- 文档/规格：`openspec/changes/bench-observation-ontology-metric-defs-evidence/*`、`product-blueprints/bench-observation.yaml`（links + version 3→4 + history v4）。