# Tasks: registry-retirement-closeout

- [x] 1.1 `docs/registry-retirement-ledger.md`：schema v2——六面 `decommissioned` + `decommission` 块（completed、6 证据键）+ 每面 `gates_waived` + `base_teardown.evidence`；F1–F9 2026-12-24 复测，旧 F1–F11 移入 §9
- [x] 1.2 `docs/registry-retirement-evidence-2026-12-24.md`：F1–F9 取证命令与读数 + F8 回滚锚 + 保留清单
- [x] 1.3 `scripts/check-registry-retirement.mjs`：v2 机检（DECOMMISSION_REQUIRED_GATES / DECOMMISSION_EVIDENCE_KEYS / gates_waived / decommission 块）
- [x] 1.4 `test/registry-retirement.test.mjs`：+26 行 v2 用例；`node --test test/registry-retirement.test.mjs` → 25 pass
  - **verify**: `node scripts/check-registry-retirement.mjs` → rc=0，`[scan] … 6 faces, 20 routes, 9 facts`
- [x] 1.5 `scripts/make-public-snapshot.mjs`：`docs/registry-retirement-evidence-2026-12-24.md` 加入 EXCLUDE_PATHS（含节点名/tailnet IP，同类 ledger）
- [x] 1.6 回填登记：`product-blueprints/facet-core.yaml` v37 新增 `us-unified-capability-gateway` 并挂本 change
- [x] 2.1 集群下线执行（2026-12-24，已实测）：`mcp-registry` 四部署 replicas=0、`mongodb-backup` suspend=true；Argo app `mcp-registry` Synced rev `9b150456`；ns 内 pods=0；消费方探针 6/6 200；旧端点活引用 0
- [x] 3.1 复核归档（待 Tide admit / archive sweep）：`openspec validate registry-retirement-closeout --strict` 通过