# 平台域资产面核查（2027-01-02）

范式定义 `config/paradigms/solution-pack-consolidation.json` 的 `scope.platformDomains = shared / blueprints / wire / facet / wanxing / releases / adopted` 不参与域收敛（`scopeKind=platform`），只受分层闸 R1–R4 约束。

本轮资产面动作：

- `shared/harness-constructor` 补 `abilityRefs: [{ id: "fleet-forging", range: "^1" }]`，其 4 个构造纪律技能随 `abilities/fleet-forging/ability.json` 一起上收。
- `commitment` 5 个协议资产的 `version: "2"` 统一为 semver `"2.0.0"`（见 `paradigm-domain-commitment.md`）。
- `blueprints` / `wire` 的包不设 entry、不折叠；`scripts/paradigm-migrate.mjs scan` 计为 platform，不产生 P0–P5 违规；`scripts/paradigm-ref-check.mjs` 对全部 86 个 manifest 的能力引用检查 unknown=0。
