# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-multi-machine-dev-fleet-stories.mjs`：按 `--story us-mm-facet-dispatch --scenario A1|A2` 逐场景真跑 `facet/tide-node-dispatch.test.mjs` 的对应顶层用例（`--test-name-pattern "^A1:"` / `"^A2:"`，TAP 汇总核对通过条数与用例名），输出 `pass us-mm-facet-dispatch.<scenario>`；无参调用退出 0（不干扰单元分片）
- [x] 1.2 新增 `acceptance.yaml`：以 `command-succeeds` 把 `us-mm-facet-dispatch.A1` / `.A2` 绑定到上述探针命令
- [x] 1.3 新增 `specs/facet-tide-node-dispatch/spec.md` 规格增量，锁住目标节点能力裁决与节点侧领取交付（A1）、离线/缺 harness 拒绝且禁止静默改派本机（A2）与探针真跑口径
- [x] 1.4 在 `product-blueprints/multi-machine-dev-fleet.yaml` 为 `us-mm-facet-dispatch` 登记 `links.changes: [multi-machine-dev-fleet-facet-dispatch-evidence]`（`status: draft` 保持不改），version 2 → 3，updated 2026-12-29，追加 history v3
- [x] 1.5 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-023-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A1` → `pass us-mm-facet-dispatch.A1`
- [x] 2.2 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A2` → `pass us-mm-facet-dispatch.A2`
- [x] 2.3 `node --test facet/tide-node-dispatch.test.mjs` → `tests 5 / pass 5 / fail 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs multi-machine-dev-fleet-facet-dispatch-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/multi-machine-dev-fleet.yaml` 与 `openspec validate multi-machine-dev-fleet-facet-dispatch-evidence --strict` 通过
- [x] 2.6 实时缺口扫描确认 `us-mm-facet-dispatch` 不再命中 no-carrier story gap（已被本 change 作为活跃载体承接）

## Workflow follow-up

- 已用 `openspec archive multi-machine-dev-fleet-facet-dispatch-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-multi-machine-dev-fleet-facet-dispatch-evidence/`，并把 `specs/facet-tide-node-dispatch/spec.md` 合并进 `openspec/specs/facet-tide-node-dispatch/spec.md`（3 条 Requirement 新增，Purpose 已补写）；故事 status 保持 draft，由 Tide gate/verdict 按 `acceptance.yaml` 的场景证据结算。
- 后续若扩展跨节点派发的能力裁决或节点 worker 行为，同步更新 `facet/tide-node-dispatch.test.mjs` 与场景探针，保持 A1/A2 用例名与 TAP 通过条数判据。