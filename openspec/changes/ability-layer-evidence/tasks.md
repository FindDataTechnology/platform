# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `acceptance.yaml`：15 条 `command-succeeds` 场景声明，覆盖蓝图 7 条已实现故事（versioned-object / registry-api / rbac-operator / upgrade-safety / runtime-health / channel-governance / domain-import）的全部 Given/When/Then 场景；target 用单引号包裹（含 `: ` 与双引号正则模式），每条均为仓内可复跑 `node --test` 命令
- [x] 1.2 新增 `proposal.md`（`lane: fix` + 7 条 `stories:` + `## Stories`）、`specs/ability-layer-evidence/spec.md`（8 条 ADDED requirements）与本 `tasks.md`

## 2. 蓝图双侧登记

- [x] 2.1 `product-blueprints/ability-layer.yaml`：7 条已实现故事的 `links.changes` 指向 `ability-layer-evidence`；`status` 保持 `draft`；规划故事 `us-ability-multi-domain-rollout` 不加 links、不补证据

## 3. 验证（2026-12-29 实测）

- [x] 3.1 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-layer.yaml` → `OK — 8 story(ies), version 1` / strict 通过（exit 0）
- [x] 3.2 `node scripts/check-story-acceptance-decl.mjs ability-layer-evidence` → `ability-layer-evidence: 15 scenario declaration(s) valid`（exit 0）
- [x] 3.3 `openspec validate ability-layer-evidence --strict` → `Change 'ability-layer-evidence' is valid`（exit 0）
- [x] 3.4 `node scripts/check-product-blueprint.mjs changes --json` → ability-layer 报告 errors=0 / warnings=0；`ability-layer-*` change 无 errors；全仓 11 条既有 errors 属其他方向（与本 change 无关）
- [x] 3.5 15 条 target 命令逐条实测 → 15/15 exit 0：
  - versioned-object-1：`publish requires compatibility.breaking|cross-major publish gate`（store + routes）→ 2 pass
  - versioned-object-2：`packages/facet-kernel/src/ability.test.js` → 14 pass
  - registry-api-1：`facet/ability-routes.test.mjs` → 11 pass
  - registry-api-2：`facet/cli/ability-commands.test.mjs web/src/lib/abilities-client.test.mjs` → 19 pass
  - rbac-operator-1：`test/ability-v2-rbac.test.mjs` → 3 pass
  - rbac-operator-2：`test/ability-mount-patrol.test.mjs` → 2 pass
  - upgrade-safety-1：`v3 store: getAbilityDiff` → 1 pass；upgrade-safety-2：`v3 store: previewChannelMove` → 1 pass
  - runtime-health-1：`v4 store: getAbilityHealth` → 1 pass；runtime-health-2：`v5 store` → 2 pass
  - channel-governance-1：`scripts/test-ability-channel-guard.mjs` → 2 pass；channel-governance-2：`v6 store|v7 store|v8 store` → 3 pass；channel-governance-3：`v6/v7/v8 routes` → 1 pass
  - domain-import-1：`scripts/test-ability-domain-import.mjs` → 8 pass；domain-import-2：`mergePackAbilityRefs|write-pack-refs dry-run` → 2 pass
- [x] 3.6 `git diff --check` → exit 0

## Workflow follow-up

- 归档时把 `specs/ability-layer-evidence/spec.md` 合并进 `openspec/specs/ability-layer-evidence/spec.md`；故事 `status` 由 Tide gate/verdict 依据本 change 场景证据判定，不手改。
- 线上可见面证据（`docs/ability-layer.md` §6）不作为离线 gate 命令；若后续将线上验收脚本化，另开 change 并在规格中新增 REQ。