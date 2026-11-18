## Why

知验台侧刚把评测结论统一成一条可查询的记录（`add-eval-verdict-ledger`，已在 `law-bench-internal` 落地）：每条结论带被评对象地址、尺子 digest、四道门之一、**三态结局**与基线引用。结论落库那一刻起，「这次评测能不能和上次比」在数据层有了答案。

但**没有人能看见它**。壹座侧今天只有 `TuningPage`（技能候选 + 人格空态），它读的是自己的 SQLite `skill_candidates.eval_report`——一份只有 skill 一域、且与知验台台账无关的本地 JSON。于是：

- **主人看不到全局**（这正是提出的 C 项）。六条线的迭代在各自内部空转，主人只能读六份口径不同的报告自己拼。台账有了，读面没有。
- **舰队回写的是运行台账，不是评测结论**。`add-bench-ops-tools` 的 `bench_run_report` 能回写「这轮跑了什么」，但带不上「用了哪把尺子的哪一版、过没过、判成什么」。于是复测结论无法引用晋升前基线，闭环在末尾仍断着。
- **「评测没跑成」在两边各有一套词**。paas 的 `skill-eval.js` 用 `markUnevaluated`，知验台用 `outcome='inconclusive'`。同一条纪律两份实现，迟早有一份被改错。

这个 change 只做一件事：**把知验台的结论台账读进壹座，并把回写通道补上身份**。

## What Changes

- **三个只读工具**，加进与 `bench_proposal_submit` **同一个** stdio 服务器（不新建第二个 MCP 入口，同源同凭据同纪律）：
  - `bench_verdict_list` — 按对象/门/结局筛选，返回结论摘要（含 `provisional` 与 baseline 差）
  - `bench_verdict_get` — 取一条结论的逐条判据与原件引用
  - `bench_ruler_list` — 列出某域可用的尺子及其 digest（舰队自评前先知道用哪把尺）
- **回写通道补身份**：`bench_run_report` 的入参扩展四项——`ruler_kind` / `ruler_key` / `ruler_digest` / `gate` / `outcome`。不给这些时行为与今天一致（旧路径零变化），给了则落成一条完整结论。
- **`outcome` 三态贯通**：paas 侧不再自造「未评测」词汇，一律映射到知验台的三态；`provisional` 由对端给出，不在本地重算。
- **一个读面**：`/tuning` 页扩展「我的对象记分卡」区块——对象最新结论、与基线的差、是否可晋升、provisional 明示。**纯读**：页面不触发任何评测。

## Capabilities

### New Capabilities

- `bench-verdict-tools`: 壹座侧访问知验台结论台账的三个只读工具 + 回写身份扩展的契约——入参/返回形状、三态结局透传、`provisional` 由对端给、筛选语义、以及「不做本地二次判定」的边界。

### Modified Capabilities

- `pack-console` 或既有 `supply-studio` 面：`/tuning` 页增「对象记分卡」读区——呈现该账号可见对象的最新结论、基线差与晋升资格；纯读，不触发评测。（若评审认为应挂到别的区，改为对应 capability，形状不变。）

## Impact

- **代码（paas）**：`lib/bench-ops-client.js`（既有文件，扩三个读函数 + 一个写函数签名的可选字段）、`server/bench-ops-mcp.js`（既有 stdio 服务器，注册三个新工具）、新 REST 读路由（`GET /api/tuning/verdicts`）、`web/src/components/tuning/*` 新读区。
- **契约测试**：沿 `scripts/test-bench-ops-client.mjs` 的注入式风格——`transport=` 注入假对端，覆盖三态透传、筛选语义、缺凭据结构化报错、对端 404 = 该面未上线如实报错。
- **依赖（law-bench-internal）**：`add-eval-verdict-ledger` 的结论行与查询面。**两侧须同片**：客户端先按「对端 404/未部署 = 该面未上线」如实报错，不得把缺失当成空结果。
- **既有行为**：`bench_proposal_submit` 零变化；`skill_candidates.eval_report` 保留为本地原件（台账不搬它）；现有 `bench_run_report` 调用方不受影响（新字段全可选）。
- **风险**：新增三个读工具扩大了工具面。缓解：全部只读、按域授权、凭据沿用既有 `BENCH_CONSUMER_TOKEN`；工具自身零本地持久化。

## 落地时发现并修正的两处

1. **`recordRun` 的 `outcome` 已有含义**。初稿把结论身份平铺成 `gate` / `outcome` 两个顶层字段，实现时立刻与运行台账的 `outcome`（ok/partial/failed/skipped）撞名——一次 ok 的运行会被当成 pass 的结论。已改为嵌套 `verdict` 对象，两套词汇在载荷里物理分开，并有一条测试钉住「它们永不合并」。

2. **ownership 过滤没有 owner 列可用**。初稿写 `WHERE created_by = ?`，实际 `user_presets` / `custom_skills` 都没有该列（单用户 cell 语义），只有 `skill_candidates` 有 `proposed_by`。已按真实 schema 实现，并在代码注释里写明「哪些能按人筛、哪些只能按 cell 筛」。
