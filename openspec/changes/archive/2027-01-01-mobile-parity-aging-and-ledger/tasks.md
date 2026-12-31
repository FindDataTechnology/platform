# tasks — mobile-parity-aging-and-ledger

- [x] 1. `scripts/mobile-parity-classification.json`：所有 `计划中` 状态对象补 `since: "2026-12-30"`（已有），不动 `已有`/`明确不做` 条目，不动 schema
  - 验证：`node openspec/changes/mobile-parity-aging-and-ledger/acceptance/mobile-parity-aging-and-ledger.mjs` → `PASS 计划中 53 条均有 since`；53 条计划中（miniapp 27 + app 26）全部 `since=2026-12-30`，schema 仍为 `mobile-parity-classification/1`，`已有`/`明确不做` 43 条未改（JSON 解析后逐条核对）。
- [x] 2. `scripts/mobile-parity-gate.mjs`：`evaluateParity` 接受 `now`/`maxPlannedAgeDays`，校验 `计划中` 必须有合法 `since`，对超过阈值的条目产 `mobile-parity-aged-planned` 候选并写进 md/json 报告；门 verdict 保持 pass（合法分类不因老化判红）
  - 验证：`node scripts/mobile-parity-gate.mjs --out evidence/mobile-audit/out` → `verdict=pass`、`unclassified=0`、`parity-candidates.json count=0`、`parity-report.json agedPlanned=0`；老化夹具（since=2026-11-21，now=2026-12-31）→ `ok=true`、`agedPlanned=2`、`candidates=2（kind=mobile-parity-aged-planned）`；缺 since → `ok=false`、`problems=2`。`now`/`maxPlannedAgeDays` 参数与 `MOBILE_PLANNED_MAX_AGE_DAYS` 环境变量覆盖由单测证明。
- [x] 3. 单测与负例自证：在 `scripts/test-mobile-parity-aging.mjs`（或既有 parity 单测）验证三态——新鲜计划中 0 候选、老化计划中 ≥1 候选且点名路由、缺 `since` 判 problem；原文跑一遍 `node scripts/mobile-parity-gate.mjs --out evidence/mobile-audit/out` 确认当前 11/11 分类仍 PASS 且候选 0
  - 验证：`node --test scripts/test-mobile-parity-aging.mjs` → `tests 11 / pass 11 / fail 0`（`# pass 11`）；真实分类表跑门 `verdict=pass`、`classified=48 unclassified=0`、候选 0。
- [x] 4. 复制两批 r27 的 `.md` 与 `.json` 到 `docs/verification/mobile-r27-rollout/`，在 `product-blueprints/mobile-clients.yaml` 升 version 20、补 r25+r27 history 和 A3 老化判据，并把证据引用指到随仓路径；跑 `node scripts/check-product-blueprint.mjs --strict product-blueprints/mobile-clients.yaml`（或该脚本现行用法）确认校验过
  - 验证：`node scripts/check-product-blueprint.mjs --strict product-blueprints/mobile-clients.yaml` → `OK — 13 story(ies), version 20` + `✔ strict 通过`；`docs/verification/mobile-r27-rollout/` 含 prod-ff04373 / prod-38eb4f8 的 md+json 共 4 个文件（不含 PNG）；蓝图 history v20 含 `sourceCommit fb86327d63`、r25/r27、`docs/verification/mobile-r27-rollout/`，`S-mobile-version-drift-gate` 新增 A3。
- [x] 5. 在 `openspec/changes/mobile-parity-aging-and-ledger/notes/` 写验证记录：真实分类表跑一次 + 老化夹具跑一次的前后对照
  - 验证：`openspec/changes/mobile-parity-aging-and-ledger/notes/verification-2026-12-31.md` 记录了真实分类表 before/after、旧门 vs 新门三态夹具对照表、单测与 strict 输出、acceptance 输出。
