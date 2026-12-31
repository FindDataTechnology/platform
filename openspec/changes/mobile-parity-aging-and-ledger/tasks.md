# tasks — mobile-parity-aging-and-ledger

- [ ] 1. `scripts/mobile-parity-classification.json`：所有 `计划中` 状态对象补 `since: "2026-12-30"`（已有），不动 `已有`/`明确不做` 条目，不动 schema
- [ ] 2. `scripts/mobile-parity-gate.mjs`：`evaluateParity` 接受 `now`/`maxPlannedAgeDays`，校验 `计划中` 必须有合法 `since`，对超过阈值的条目产 `mobile-parity-aged-planned` 候选并写进 md/json 报告；门 verdict 保持 pass（合法分类不因老化判红）
- [ ] 3. 单测与负例自证：在 `scripts/test-mobile-parity-aging.mjs`（或既有 parity 单测）验证三态——新鲜计划中 0 候选、老化计划中 ≥1 候选且点名路由、缺 `since` 判 problem；原文跑一遍 `node scripts/mobile-parity-gate.mjs --out evidence/mobile-audit/out` 确认当前 11/11 分类仍 PASS 且候选 0
- [ ] 4. 复制两批 r27 的 `.md` 与 `.json` 到 `docs/verification/mobile-r27-rollout/`，在 `product-blueprints/mobile-clients.yaml` 升 version 20、补 r25+r27 history 和 A3 老化判据，并把证据引用指到随仓路径；跑 `node scripts/check-product-blueprint.mjs --strict product-blueprints/mobile-clients.yaml`（或该脚本现行用法）确认校验过
- [ ] 5. 在 `openspec/changes/mobile-parity-aging-and-ledger/notes/` 写验证记录：真实分类表跑一次 + 老化夹具跑一次的前后对照
