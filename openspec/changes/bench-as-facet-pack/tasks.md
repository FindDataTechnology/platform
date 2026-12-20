# 任务：bench-as-facet-pack

- [ ] 1.1 新增 `packs/bench/` 官方 pack 声明：`manifest.json`（`bench` 块 + `facetPlugin` 段）+ `skills/bench-admin/SKILL.md` + `test/bench-pack-manifest.test.mjs`
  - `bench` 块：`mode: use`、`assets: [ontology, ruler, gold, eval-suite]`、`source: { tier: official, name, version, digest }`、`store: { home: platform }`
  - `facetPlugin`：`id: bench`、`provides.routes: ["/bench/*"]`、`provides.surfaces: ["bench-assets"]`、`contributes: ["service","skill"]`、`requires: { core: ">=0.5" }`
  - 负例：删 `ontology` / `eval-suite` → `validatePackManifest` 红并点名；`store.home` 写地址 → 地址先于枚举拒绝
- [ ] 1.2 `packs/bench/facet-plugin/index.mjs`（facet 本地 bench 能力面）+ `test/bench-pack-plugin.test.mjs`
  - `GET /bench/status`（`state` ∈ `BENCH_REPORT_STATES`；`customer` 无绑定 → `awaiting-store-binding` 不回落；`platform` → `bound`）
  - `GET /bench/assets`（四类资产各带 `version` + `digest`，读 `stateDir` 台账、断网可读）
  - 装 → 面出现；卸 → `/bench/*` 404 且台账保留；重装读回同版本
  - 测试用 `createPluginHost` 在临时 root 真装/卸 `packs/bench`
- [ ] 2.1 审核（`npx openspec validate bench-as-facet-pack --strict`）
- [ ] 3.1 验证：`node --test test/bench-pack-manifest.test.mjs test/bench-pack-plugin.test.mjs` + `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml`