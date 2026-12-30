# facet-tide-node-dispatch Specification

## Purpose
锁定多机开发舰队故事 `us-mm-facet-dispatch`（facet 跨节点派发 tide 卡）的验收场景口径与可复跑证据边界：facet 从共享 work 节点注册表按节点在线状态、`capabilities` 与 `harness` 裁决目标节点并派卡，节点侧领取并在自己的 git worktree 交付；目标节点离线或缺少卡声明的 harness 时具名拒绝（`node_unavailable` / `capability_missing`）且绝不静默改派本机。判据以真实跨边界运行为证据——真跑 `facet/tide-node-dispatch.test.mjs`（真实 express 路由、共享 wave 台账、facet work 节点注册表与真 git worktree）与 `scripts/test-multi-machine-dev-fleet-stories.mjs` 场景探针。

## Requirements

### Requirement: facet 按目标节点能力裁决跨节点派发，节点侧领取并在自己的 worktree 交付

facet SHALL 从共享 work 节点注册表读取节点在线状态、`capabilities` 与 `harness`，在 `POST /api/facet/tide-dispatch/cards` 按卡声明的 harness 与 capabilities 裁决目标节点；通过后 SHALL 把卡写入共享 tide 台账、只 `assignTo` 目标节点并保持 `offered`，facet 宿主 MUST NOT 本地起 lane 或产生 claim。节点侧领取路径（`runTideNodeTick` / `createTideNodeWorker`）SHALL 以节点 id 为 claim agent 领取该卡，并在该节点 git worktree（分支 `tide-node/<nodeId>/<taskId>`）产生交付提交、记录 `task.node_delivery_commit` 事件。

#### Scenario: 派 implement 卡到在线节点 xinru2-win，台账 claim 为该节点且该机 worktree 产生交付提交（A1）

- **WHEN** 运行 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A1`
- **THEN** 退出 0 并输出 `pass us-mm-facet-dispatch.A1`；真跑 `facet/tide-node-dispatch.test.mjs` 的 `A1:` 用例：注册表列出在线 `xinru2-win`（`harness=doubao-cdp`、`capabilities` 含 `windows` 与 `doubao-cdp`）；派发返回 201 且 `node=xinru2-win`、`status=offered`；节点 tick 前台账无 `task.claimed`、任务 `assignTo=xinru2-win`；tick 后唯一 `task.claimed` 的 `detail.agent=xinru2-win`（非本机 `owner@local`/`tide-worker`），真实 git worktree `tide-node/xinru2-win/impl-a1` 的 HEAD 是新的交付提交（subject 匹配 `tide-node(xinru2-win): deliver impl-a1`），并落 `task.node_delivery_commit` 事件（`nodeId=xinru2-win`、`sha` 与提交一致）

### Requirement: 目标节点离线或缺少卡声明的 harness 时保持 offered 并记具名拒绝，禁止静默改派本机

当目标节点不在注册表、状态非 `online`（离线/`stale`）或缺少卡声明的 harness / capabilities 时，`POST /api/facet/tide-dispatch/cards` SHALL 拒绝派发并以具名错误返回：节点不可用 MUST 返回 409 `node_unavailable` 并在任务上记录 `node_unavailable` 事件，缺能力 MUST 返回 409 `capability_missing` 并记录 `capability_missing` 事件；两种拒绝下卡 MUST 保持 `offered` 且 `assignTo` 仍钉在请求的目标节点，MUST NOT 产生 `task.claimed`，也 MUST NOT 静默改派到其他在线节点或本机（负例）。节点侧 tick MUST 跳过缺少其 harness 的卡（不 claim）；只有调用方显式重新指定有能力的节点才允许改变 `assignTo`。

#### Scenario: 目标节点离线或缺 harness 时卡保持 offered 并记 node_unavailable / capability_missing（A2）

- **WHEN** 运行 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-facet-dispatch --scenario A2`
- **THEN** 退出 0 并输出 `pass us-mm-facet-dispatch.A2`；真跑 `facet/tide-node-dispatch.test.mjs` 的两条 `A2:` 用例：节点心跳过期（stale）时派发回 409 `node_unavailable`，未知节点同样 `node_unavailable`（`reason=node_not_registered`），卡保持 `offered`、`assignTo=xinru2-win`、落 1 条 `node_unavailable` 事件且无 `task.claimed`、另一在线节点 `win-chengsi` 未被改派；目标节点缺卡声明的 `doubao-cdp` harness 时回 409 `capability_missing`（`detail.missingHarnesses=["doubao-cdp"]`），卡保持 `offered`、落 `capability_missing` 事件且无 claim，该节点 worker tick 跳过不执行（`skipped=[task, capability_missing]`），随后显式改派到 `xinru2-win` 才返回 201 并更新 `assignTo`

### Requirement: 故事场景判据以真实跨边界装配运行为证据

`scripts/test-multi-machine-dev-fleet-stories.mjs` SHALL 按 `--story us-mm-facet-dispatch --scenario A1|A2` 逐场景真跑 `facet/tide-node-dispatch.test.mjs`（真实 express 路由、共享 wave 台账、facet work 节点注册表与真 git worktree），并从 TAP 汇总确认实际通过条数（A1 ≥1、A2 ≥2）与期望用例名；未匹配到用例、任一断言失败或缺少运行依赖（`express`、`git`）时 MUST 具名报红（非零退出），不得放绿或改为静态文本断言。

#### Scenario: 场景声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs multi-machine-dev-fleet-facet-dispatch-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/multi-machine-dev-fleet.yaml`
- **THEN** 2 条场景声明 valid；`product-blueprints/multi-machine-dev-fleet.yaml` 的 `us-mm-facet-dispatch` 的 `links.changes` 含 `multi-machine-dev-fleet-facet-dispatch-evidence`（故事 `status` 仍为 `draft`）
