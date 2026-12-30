# Tasks: node-placement-gate

- [x] `packages/facet-kernel/src/work.js`：导出 `placementGateForNodeRecord(task, nodeRecord)`；`nodePlacementVerdict` 在 `requires.resources` 时以账本节点记录为准（无记录回落内存画像，无 profile → `node_profile_missing` 含「节点不支持/无画像」，有画像不满足 → `no_matching_node`）
- [x] `packages/facet-kernel/src/work.js`：`executeDue` 对 `NODE_PROFILE_MISSING` / `NO_MATCHING_NODE` 的租约拒绝按放置跳过（skipped + reason + detail），不计 `busy`
- [x] `packages/facet-kernel/src/work-store.js`：`taskLeasePlacementGate` + 四个后端 `acquireLease` 统一闸（仅 task 租约 + requires.resources 卡；本地引擎 holder 放行）
- [x] `packages/facet-kernel/src/work-store.js`：postgres 懒安装 `work_task_lease_placement_gate` 触发器（BEFORE INSERT OR UPDATE ON work_leases，WHEN NEW.kind='task'，无 profile → P0001 NODE_PROFILE_MISSING）
- [x] `test/facet-work-node-placement-gate.test.mjs`：6 条真跑用例（A1、A2、普通卡/本地引擎不误伤、有画像不满足 NO_MATCHING_NODE、sqlite 后端、postgres 触发器裸 SQL 拒绝）
- [x] `scripts/test-wanxing-runtime-stories.mjs`：登记 `us-wxr-node-placement-gate.A1/A2` 判据
- [x] `docs/facet-work-nodes.md`：追加 §13（两层闸语义 + 三台节点升级步骤 + 真机实证）
- [x] `openspec/changes/node-placement-gate/`：`.openspec.yaml` / `proposal.md` / `acceptance.yaml` / `specs/node-placement-gate/spec.md` / `tasks.md`
- [x] 真机：新 bundle `58ccb4b10da469279714b516` 铺到 win-admin / win-xinru2-acp / win-xinru3 并重启，三台心跳带 profile/labels
- [x] 真机：gpu 卡 `us-wxr-node-placement-gate-gpu-20261231` 只落临时声明 gpu=1 的 win-xinru3（committed / verdict pass / run 记录 node+labels），另两台 skip `no_matching_node`；实验后 win-xinru3 已还原 auto 画像（gpu=0）

## 收口

- [x] `FACET_WORK_STORE_TEST_URL=… node --test test/facet-work-node-placement-gate.test.mjs` 6/6 通过
- [x] `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-node-placement-gate --scenario A1` 与 `A2` 均输出 pass
- [x] `node scripts/check-story-acceptance-decl.mjs node-placement-gate` 通过
- [x] `openspec validate node-placement-gate --strict` 通过
