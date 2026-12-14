# Proposal

## Why

用户要求"接手所有 change、按 tide 流程实现,过程中发现问题就优化 tide/facet"。用真实盘面(2026-12-10,`openspec/changes/` 27 条在途)跑这套流程时,暴露了 tide 派发链路的**三个结构性缺口**——它们让"派 worker 实现 change"在真实 backlog 上**quality 塌方或根本派不了**:

1. **env-gated task 与可编码 task 混在同一张卡**:tide 派发粒度是**整个 change 一张卡**(`--changes a,b`,一 change 一 worker)。而真实 backlog 里绝大多数 change 的 open task 是**真机/CI/模拟器/跨仓/真事件**才能判的尾巴(~15 条 change 只剩 1 个纯尾巴 task;add-payment 的 8.x 要独立仓+真 usage)。worker 拿到整卡只能做能做的、真机尾巴它做不了 → gate 判 `unknown`/`blocked`,整卡被误判失败——**能编码的做完了也不算数**。

2. **跨仓 change 派不了**:tide 绑**单 repo**(`--repo <r>`)。但 `build-tide-pack-from-topology` 主体在独立仓 `fleet-packs/`(template.json + 铸造闸),`paas-tide` 只是薄读取器;`add-payment` 8.4 要抽独立仓。这类 change 一次派发覆盖不了两仓,单边落一半还会让 `--check`/铸造短暂红(change 自己就写了"须成对、不单边")。

3. **多会话抢同一 repo/文件无协调**:真实演练中 `agent-session-supervisor` 已被**另一个会话**在写(`session-supervise.js` 在途未提交)。tide 派 worker 到同一 worktree/repo 会与在途会话撞同一文件;当前 tide 没有"这 repo/文件有人在动"的探测。

这三个缺口不是"再派一轮能补的活",是**tide 作为编排器的能力边界**。不修它们,把 27 条在途塞进 tide 只会产出假 unknown 尾巴、跨仓半成品、多会话互相覆盖——正是用户说"要优化 tide"的地方。

## What Changes

- **① 卡片区分 task 类型 + gate 诚实判**:派发前识别一个 change 的 open task 里哪些是 `machine-codeable`(worker 能编码+本机可验)、哪些是 `env-gated`(真机/CI/模拟器/跨仓/真事件)。派发**只把 machine-codeable 编成 worker 的验收判据**;env-gated 的分成"待环境"清单,**gate 不因"真机没验"判整卡失败**,而是如实标 `env_gated_pending`(既非 pass 也非 fail——与 gate 现有 unknown 语义区分:这是"本轮不适用范围",不是"判不出")。
- **② 跨仓 change 的派发**:change 卡声明它横跨多个仓(`repos: [paas-tide, fleet-packs]` + 每仓各自的 file whitelist / 分支),tide 能为每个仓开一张子卡或要求调用方逐仓 `--repo` 分别派,**禁止单边落**(一个 repo 的 commit 推了、另一个没推 → 标 blocked 直到成对)。
- **③ 在途冲突探测**:派发前检查目标 repo/worktree 是否脏(未提交改动>阈值)、是否有最近提交(另一个会话在动)、分支是否像调用方自己的——命中则**拒派并点名**(不静默撞车),照 AGENTS.md「多会话并发写同仓」的用户裁决。

## Capabilities

### New Capabilities
- `tide-dispatch-gaps`: tide 派发链路的三个结构性缺口——task 类型区分与 env-gated 诚实判定、跨仓 change 的成对派发、在途冲突探测拒派。

### Modified Capabilities
（无独立 spec 改动;本条新能力自含。与现有 `tide-task-dispatch` / `task-flow` 互补:不改其派发语义,加"能不能派、派什么、多仓怎么配"。）

## Impact

- 修改:`scripts/tide-run-backlog.mjs`(派发前分类/冲突探测/多仓)、`server/tide-task-card.js`(卡片带 task 分类与 repos)、`server/tide-dispatch.js`(gate 接 env_gated_pending)、`server/tide-gate-probes.js`。
- 新增:task 分类器(纯函数:`classifyOpenTasks(tasksMd)` → `{codeable, envGated}`)、冲突探测器(`checkRepoInFlight(repo)` → `{dirty,recent,foreignBranch}`)。
- 不破坏:`--changes` 单仓派发照常;跨仓/分类是增量。
