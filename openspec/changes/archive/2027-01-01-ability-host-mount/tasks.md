# ability-host-mount — 任务

- [x] 1.1 `facet/acp-ability-mcp.mjs`（纯函数）+ 单测 11 条：声明并集/网关收窄/端点兜底/skipped 原因
- [x] 1.2 resident 接线 `facet/acp-chat.js`：`#prepareAbilityTurn` 合并 ability 行进 `mcpPlan`，`ensureStarted` 发 `session/new`（operator 优先），`abilityMount.mcp` 记账；`acp-chat.test.mjs` 22 条通过（含新增端到端）
- [x] 2.1 `quant-compute-core@1.0.0`（fd-quant 53 件）发布 stable，云端 `GET /api/abilities/quant-compute-core` 可解析
- [x] 2.2 `paper-trading-core@1.0.0`（fd-paper-trading 19 件）发布 stable
- [x] 2.3 `artifact-building@1.1.0`（wire-build-mcp 16 件，保留原 3 张技能卡）发布 stable
- [x] 3.1 矩阵重跑：servers_with_ability 11→14 / without 21→18 / abilities 58→60；证据 `docs/ability-portfolio/ability-host-mount-2027-01-01.md`
- [x] 3.2 蓝图 `ability-layer.yaml` v12：新增 `us-ability-host-mount`（draft，不手改 verified）
- [x] 4.1 给 fleet-packs 里消费 fd-quant / fd-paper-trading / wire-build-mcp 的 pack 写 `abilityRefs`：`derive-ability-refs.py --coverage server --only-abilities …` 扫 73 包（全覆 9/部分 19/缺口 45/写回 21，fleet-packs d2ce203）
- [x] 4.2 云端部署 `lib/ability-store.js` 的 deprecated 派生修复：合入 gitee/main c453ab0fc4+7dfee4002d → 快照 b4e563b → facet-b4e563b → 部署仓 fe10428a 滚 all-services/prod/facet.yaml → ArgoCD 同步 deploy/facet 1/1；线上 `GET /api/abilities/erp-ledger` deprecated=true（证据 `docs/ability-portfolio/ability-refs-endpoint-backfill-2027-01-01.md` §三）
- [x] 4.3 19 个「有 mcpServers 但未写 endpoint」的 active ability 两源比对回填端点并 patch 升版发布，云端 60 ability 无缺 endpoint（证据 `docs/ability-portfolio/ability-refs-endpoint-backfill-2027-01-01.md`）
