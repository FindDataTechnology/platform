# ability-layering-finance-erp-pilot — 任务

- [x] 1.1 `erp/erp-order-to-cash-fleet` 声明 `abilityRefs: erp-ledger-core@^1`，校验器通过、保留 `mcpServers`（fleet-packs@71c42d2）
- [x] 2.1 误发重复能力 `erp-ledger@1.0.0` → lifecycle deprecated + `replaced-by erp-ledger-core@1.0.0`
- [x] 2.2 `erp-ledger-core` 补工具面：1.0.1 = `fd-erp-ledger-mcp` + 32 件 `allowTools`（1.0.0 的 `mcpServers` 是空的）
- [x] 3.2 按工具面覆盖给域内方案写引用：14 可挂 / 4 缺口（fleet-packs@36069f4 + 7842b67 事故修复）；域级 R1 18 → 4
- [x] 3.1 域快照（19 pack，带 provenance）+ `--expect-clean` 迁移判据
- [x] 4.4 `deprecated` 收敛为生命周期单一出处（`lib/ability-store.js` + 单测 28 通过）
- [x] 4.2 「宿主按 ability 声明代挂 MCP」实现（resident ACP chat）——见 `openspec/changes/ability-host-mount/`（`facet/acp-ability-mcp.mjs` + `acp-chat.js` 接线，单测 11 + acp-chat 22）；去内嵌 `mcpServers` 的前置已闭合，本域 4 条红仍是能力缺口（4.3）
- [x] 4.3 造两个缺口能力：「舰队铸造（fleet-architect + actions）」「仓配数量面（fd-info 4 件）」，才能清掉 teamforge×2 / warehouse-dist×2
- [x] 4.5 fleet-packs 的 pack 定义同步到注册表（两者不是同一份数据；线上 15 条 R1 另行走发布通道）
- [x] 4.6 把「跨分叉改仓库只能在远端基线上原地改」写进贡献规范（本次 36069f4 删掉 13 个包 dashboards 的教训）→ `docs/contributing.md` 一、二、三节，含 fleet-packs 12 条他人未提交改动、fd-infra-deploy 他人改动两个实例


## 4.3 / 4.5 完成证据（2027-01-02）

- 4.3：`abilities/fleet-forging/ability.json`（fleet-architect + actions + 4 个构造纪律 skill）、`abilities/warehouse-count/ability.json`（fd-info 4 件）；kernel `validateAbilityManifest` 与 `validateAbilityComposition` 均通过，`node --test abilities/paradigm-abilities.test.mjs` 2/2；本机 runtime `/api/abilities/validate` 返回 `ok:true`。
- 4.5：`scripts/paradigm-ref-check.mjs` 只读比对 fleet-packs abilityRefs 与本仓 ability 目录，已接入 `scripts/paradigm-gate.sh`；报告 `docs/ability-portfolio/paradigm-ref-sync-2027-01-02.json`（86 个 manifest、8 个引用 ability、unknown=0）。
