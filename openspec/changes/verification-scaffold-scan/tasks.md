# Tasks: verification-scaffold-scan

- [x] 新增 `lib/verification-scan.js`：`scan(spec)` 输出四问（`q1_verifier`/`q2_coverage`/`q3_cost`/`q4_measurable`）+ `grade`（local→L1/delegated→L2/literature→L3）+ `verdict` + `next`
- [x] 同文件两个死法：`target.measurable=false`→`verdict=blocked`、`next.requiresContractSignature=true`、`templateGenerated=false`、待签字段含 `metric/unit/tolerance/owner`；`cost_per_run` 缺失→`q3_cost=unknown` 且 `verdict` 最高 `draft`
- [x] 新增 `scripts/verification-scan.mjs`（`--spec <json>`，支持 `--json` 与人类可读）
- [x] 新增 `scripts/probe-verification-scan.mjs`：`acc-us-vs-domain-scan-1`（local→`grade=L1` 且四问齐全、`q3_cost` 含值与单位；delegated→L2；literature→L3）
- [x] 同探针补 `acc-us-vs-domain-scan-2`（`measurable=false`+「更好用」→`verdict=blocked`、待签四字段、`templateGenerated=false`；改成 `measurable=true` 并补 metric/unit/tolerance 后重跑得非 blocked）

## 收口

- [x] 本 change 的探针两条场景全绿
- [x] `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml` 与 `node scripts/check-story-acceptance-decl.mjs verification-scaffold-scan` 通过
