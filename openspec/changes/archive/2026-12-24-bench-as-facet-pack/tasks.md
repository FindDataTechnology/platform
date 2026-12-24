# 任务：bench-as-facet-pack

- [x] 1.1 新增 `packs/bench/` 官方 pack 声明：`manifest.json`（`bench` 块 + `facetPlugin` 段）+ `skills/bench-admin/SKILL.md` + `test/bench-pack-manifest.test.mjs`
  - `bench` 块：`mode: use`、`assets: [ontology, ruler, gold, eval-suite]`、`source: { tier: official, name, version, digest }`、`store: { home: platform }`
  - `facetPlugin`：`id: bench`、`provides.routes: ["/bench/*"]`、`provides.surfaces: ["bench-assets"]`、`contributes: ["service","skill"]`、`requires: { core: ">=0.5" }`
  - 负例：删 `ontology` / `eval-suite` → 红并点名 `bench.assets`；`store.home` 写地址 → 地址先于枚举拒绝（`bench_store_home_addressed`）
  - 验证：`node --test test/bench-pack-manifest.test.mjs` → 26 tests / 26 pass / 0 fail（digest 按 `bench:<name>@<version>:<assets>` 重算对齐；含 surfaces 抢占负例：`bench-assets` 不占 `surfaces.ts` 的 reserved/owned slug，且该判据在 `knowledge`/`memory`/首个 reserved slug 上真会红）；`node --test scripts/test-pack-surfaces.mjs` → 27/27 pass（不回归）；另跑 `node scripts/check-skill-structure.mjs --pack packs/bench --strict` rc=0、`node scripts/check-skill-pointer-validity.mjs --pack packs/bench` rc=0（1 孤儿警告）、`node --test scripts/test-official-locale-gate.mjs` 5/5（新 pack 进 en 覆盖闸）、`node --test scripts/test-official-packs-lint.mjs` 6/6。
  - 实测缺口（报调度岗）：`validateBench` 只要求 `assets` 是非空的已知类数组，**不要求四类齐全**——`node --test` 里 `PIN` 用例钉住了这一事实；「删 `ontology` → `validatePackManifest` 红」这条 scenario 现口径下不会由共享校验器触发，四类齐全目前由本 pack 自己的 `missingAssetClasses`（路径 `bench.assets`）判，治疗点在 `lib/pack-bench.js`（本卡白名单外）。
- [x] 1.2 `packs/bench/facet-plugin/index.mjs`（facet 本地 bench 能力面）+ `test/bench-pack-plugin.test.mjs`
  - `GET /bench/status`（`state` ∈ `BENCH_REPORT_STATES`；`customer` 无绑定 → `awaiting-store-binding` 不回落；`platform` → `bound`）
  - `GET /bench/assets`（四类资产各带 `version` + `digest`，读 `stateDir` 台账、断网可读）
  - 装 → 面出现；卸 → `/bench/*` 404 且台账保留；重装读回同版本
  - 测试用 `createPluginHost` 在临时 root 真装/卸 `packs/bench`
  - 验证：`node --test test/bench-pack-plugin.test.mjs` → 11 tests / 11 pass / 0 fail（真宿主真装/卸 + 真 node:http 请求；`/bench/assets` 200 四类各带声明钉的 version+digest；断网用例 = 入口无 `node:http(s)|net|dns|tls` 且 `fetch` 桩零调用、载荷逐字段一致；`customer` 无绑定 → `awaiting-store-binding` 且 `state/bench/` 零文件；`platform` → `bound`；卸 → 404 + 台账逐字节不变，重装读回同 version+digest；副本删 `bench` 块 → `missing` 不是 `bound`）。红绿对照两条真红过：把 `ensureLedger` 的 `home !== "platform"` 改成 `false` → 3 红（customer 零新增 + customer 绑定 + 纯函数）；把 `benchState` 的 `awaiting-store-binding` 改成 `bound` → 2 红。回归：`node --test test/bench-pack-manifest.test.mjs` 26/26、`node --test scripts/test-pack-surfaces.mjs` 27/27、`node --test scripts/test-official-packs-lint.mjs` 6/6、`node --test scripts/test-official-locale-gate.mjs` 5/5。
  - 口径说明：`BENCH_REPORT_STATES` 与 `BENCH_ASSETS` 在入口里各留一份副本（插件被拷到 `plugins/<id>/<hash>/`，相对 import 会逃出包），单测与 `lib/pack-bench.js` 逐项对比防漂移；`bench.source.digest` 一枚钉四类共用，不另造 per-class 哈希。
- [ ] 2.1 审核（`npx openspec validate bench-as-facet-pack --strict`）
- [ ] 3.1 验证：`node --test test/bench-pack-manifest.test.mjs test/bench-pack-plugin.test.mjs` + `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml`