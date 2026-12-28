---
lane: fix
stories:
  - us-mm-facet-dispatch
---

# Change: multi-machine-dev-fleet-facet-dispatch-evidence

## Why

`us-mm-facet-dispatch`（facet 跨节点派发 tide 卡）的实现在基线 `4bd46500a9f0b309579db11801b426c21bcf85ba` 已落地：`facet/tide-node-dispatch.js` 提供节点注册表读取（`GET /api/facet/tide-dispatch/nodes`）、跨节点派卡（`POST /api/facet/tide-dispatch/cards`）、节点侧领取 tick（`runTideNodeTick` / `createTideNodeWorker`）与孤立租约回收（`POST /api/facet/tide-dispatch/reclaim`），把 facet 的节点注册表、共享 tide 台账与节点自己的 git worktree 串成同一条派发—领取—交付链路；`facet/tide-node-dispatch.test.mjs` 的 5 条用例锁住了 A1（派到 `xinru2-win` 后共享台账 claim 为该节点，并在该机 worktree 产生交付提交）与 A2（离线节点记 `node_unavailable`、缺 harness 记 `capability_missing`，卡保持 `offered` 且绝不静默改派本机）。

但蓝图故事 `us-mm-facet-dispatch` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）持续把它列为 story gap，场景证据链无法闭合。

本 change 只做验收收口：对照验收场景核验当前行为，补上可复跑的场景探针与 story-evidence change，把 change 登记到蓝图故事的 `links.changes` 并追加历史；不改运行时实现，不把故事 `status` 手改成 verified。

## Stories

- `us-mm-facet-dispatch` — facet 跨节点派发 tide 卡：操作者从 facet 选择目标节点派卡，节点侧自动起 lane，四台机器共同消化 backlog 而不是一台排队。

## What Changes

- 新增 `scripts/test-multi-machine-dev-fleet-stories.mjs`：按仓库 `scripts/test-*-stories.mjs --story <id> --scenario <id>` 约定，逐场景真跑 `facet/tide-node-dispatch.test.mjs` 的对应顶层用例（`--test-name-pattern "^A1:"` / `"^A2:"`），解析 TAP 汇总确认实际通过条数（A1 ≥1、A2 ≥2）与期望用例名，再输出 `pass us-mm-facet-dispatch.<scenario>`；没有真跑到用例或任一断言失败即具名报红，不放绿。
- 新增 change 级 `acceptance.yaml`：以 `command-succeeds` 把 `us-mm-facet-dispatch.A1` / `.A2` 分别绑定到 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A1|A2`。
- 新增 `specs/facet-tide-node-dispatch/spec.md` 规格增量：锁住目标节点能力裁决与节点侧领取交付（A1）、拒绝离线/缺 harness 且禁止静默改派本机（A2），以及场景判据以真实跨边界运行为证据。
- 在 `product-blueprints/multi-machine-dev-fleet.yaml`：为 `us-mm-facet-dispatch` 登记 `links.changes: [multi-machine-dev-fleet-facet-dispatch-evidence]`（`status: draft` 保持不改），蓝图 `version: 2 → 3`、`updated: 2026-12-29`，追加 `history` v3。
- 补全工作包文档交付物 `docs/tide/sprints/sprint-20261229-000715/pkt-023-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）。

## 判据口径

- A1：`node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A1` 真跑 `facet/tide-node-dispatch.test.mjs` 的 `A1:` 用例——节点注册表列出在线 `xinru2-win`（harness=doubao-cdp、capabilities windows+doubao-cdp）；派 implement 卡返回 201 / `status=offered` / `assignTo=xinru2-win`；节点 tick 后共享台账 `task.claimed` 的 agent 为 `xinru2-win`，其 worktree 分支 `tide-node/xinru2-win/impl-a1` 的交付提交（subject `tide-node(xinru2-win): deliver impl-a1`）真实存在。
- A2：`--scenario A2` 真跑两条 `A2:` 用例——目标节点心跳过期（stale）时派发回 409 `node_unavailable`，卡保持 `offered` 且 `assignTo=xinru2-win`，落 `node_unavailable` 事件、无 `task.claimed`，另一在线节点 `win-chengsi` 不被静默使用；节点缺卡声明的 harness 时回 409 `capability_missing`（`missingHarnesses=["doubao-cdp"]`），节点 tick 跳过不 claim，只有显式改派到有能力节点才允许换节点。

## Non-goals

- 不改 `facet/tide-node-dispatch.js`、`facet/index.js`、`lib/wave-ledger.js` 或 `packages/facet-runtime` 的派发/领取/回收运行时行为；
- 不改 `facet/tide-node-dispatch.test.mjs` 的既有断言；
- 不手改 `product-blueprints/multi-machine-dev-fleet.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不触碰其他故事（`us-mm-lease-reclaim` 等）的证据载体，不改历史归档 change。

## Impact

- 文档/规格：`product-blueprints/multi-machine-dev-fleet.yaml`（links + version 3 + history v3）、`openspec/changes/multi-machine-dev-fleet-facet-dispatch-evidence/*`、`docs/tide/sprints/sprint-20261229-000715/pkt-023-change-summary/instance.json`。
- 测试：新增 `scripts/test-multi-machine-dev-fleet-stories.mjs`（真跑既有 `facet/tide-node-dispatch.test.mjs`，需要仓库 `node_modules` 中的 `express` 与 `git` 可执行文件，缺依赖时具名报红）。