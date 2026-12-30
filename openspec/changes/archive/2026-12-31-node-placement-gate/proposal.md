---
stories: [us-wxr-node-placement-gate]
domain: facet
---

# Proposal：旧节点不得越级领取资源卡 + 三台节点升级画像能力（node-placement-gate）

## 背景

上一 change `node-profile-placement` 落地了节点画像与 `requires.resources` 放置，但把
「旧 bundle（不认识 `requires.resources`）的兼容拦截」留在范围之外：共享账本里没升级的
节点仍会照常抢走 gpu 等资源卡。蓝图故事 `us-wxr-node-placement-gate` 要求补上这道
fail-closed 闸，并把含画像能力的新 bundle 铺到 fleet 三台 Windows 节点。

## 范围

- `packages/facet-kernel/src/work.js`：导出 `placementGateForNodeRecord(task, nodeRecord)`
  纯判据；`nodePlacementVerdict` 在卡片声明 `requires.resources` 时以共享账本的
  `store.getNode(nodeId)` 记录为准（无记录才回落内存画像）：记录没有 `profile` →
  fail-closed `node_profile_missing`（message 含「节点不支持/无画像」）；有画像按
  `matchNodeResources` 判（不满足 `no_matching_node`）。`executeDue` 领取租约被账本闸
  拒绝（`NODE_PROFILE_MISSING` / `NO_MATCHING_NODE`）不再算 `busy`，按放置跳过
  （`skipped:true` + reason/detail），任务保持 pending。
- `packages/facet-kernel/src/work-store.js`：四个后端（memory / sqlite / jsonl /
  postgres）的 `acquireLease` 统一走 `taskLeasePlacementGate(...)`：只拦 `kind==="task"`
  且卡声明 `requires.resources` 的租约；holder 无节点记录（本地引擎 `kernel-<pid>`）放行；
  有记录无 `profile` → `NODE_PROFILE_MISSING`；有画像不满足 → `NO_MATCHING_NODE` +
  `detail.unmatched`。postgres 另在 `work_leases` 上懒安装库级触发器
  `work_task_lease_placement_gate`（给旧 bundle 自带 SQL 用）：`WHEN (NEW.kind='task')`，
  卡声明 `requires.resources` 且 holder 的 `work_nodes` 行无 `profile` 时
  `RAISE EXCEPTION 'NODE_PROFILE_MISSING: … 节点不支持/无画像 …'`。
- `test/facet-work-node-placement-gate.test.mjs`：真跑 work 内核 / 账本闸的 6 条用例
  （A1、A2、普通卡与本地引擎不误伤、有画像不满足 `NO_MATCHING_NODE`、sqlite 后端、
  postgres 触发器拒绝旧 bundle 裸 SQL）。
- `scripts/test-wanxing-runtime-stories.mjs`：登记
  `us-wxr-node-placement-gate.A1/A2` 可复跑判据。
- `docs/facet-work-nodes.md`：追加 §13（两层闸语义、三台 Windows 节点升级步骤与真机
  实证记录）。
- 真机部署（A2）：把含画像+闸的新 bundle（`facet.js` 4,640,090 B，sha256 前 24 位
  `58ccb4b10da469279714b516`）铺到 `win-admin` / `win-xinru2-acp` / `win-xinru3`
  并重启，三台心跳带 profile；`gpu>0` 卡只落显式声明 gpu 的节点（临时声明 `gpu:1`
  的 `win-xinru3`），其余两台 skip `no_matching_node`，实验后已还原。

## 不在本 change 范围

- 不改 `product-blueprints/wanxing-runtime.yaml`（故事状态由 Tide 结算）；不归档本 change。
- 不做按型号/配额/region 的选择器；不改 `requires.resources` 五字段语义。
- 不重启/不改造同机旧 cdp 节点（`win-xinru2` / `facet fleet node up`）；它在新 bundle
  生效前的旧进程仅作为「旧 bundle 节点」被真账本观测。

## Stories

- `us-wxr-node-placement-gate`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 绑定到
`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-node-placement-gate --scenario A1|A2`；
A2 的真机三节点升级与 gpu 卡实证见
`docs/tide/sprints/sprint-1798655533243/pkt-018-change-summary/real-host-evidence.md`。
