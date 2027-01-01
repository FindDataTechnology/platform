# ability-layering-finance-erp-pilot — 任务

- [x] 1.1 `erp/erp-order-to-cash-fleet` 声明 `abilityRefs: erp-ledger-core@^1`，校验器通过、保留 `mcpServers`（fleet-packs@71c42d2）
- [x] 2.1 误发重复能力 `erp-ledger@1.0.0` → lifecycle deprecated + `replaced-by erp-ledger-core@1.0.0`
- [x] 3.1 域快照（19 pack，带 provenance）+ `--expect-clean` 迁移判据；域级 R1 18→17
- [ ] 4.1 其余 17 个 ERP 编排包接 `abilityRefs`（等 4.2 落地后再动，避免重复 skill 收敛与工具面拆分纠缠）
- [ ] 4.2 「宿主按 ability 声明代挂 MCP」实现（`lib/ability-context.js` 目前只渲染依赖声明）——这是去内嵌 `mcpServers` 的前置
- [ ] 4.3 fleet-packs 的 pack 定义同步到注册表（两者不是同一份数据，线上 15 条 R1 要另行走发布通道）
