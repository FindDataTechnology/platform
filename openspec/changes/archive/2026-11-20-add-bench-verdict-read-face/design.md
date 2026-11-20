## Context

知验台侧（`law-bench-internal`）的 `add-eval-verdict-ledger` 已落地：`eval_runs` 上有了 subject/ruler/gate/outcome/baseline/provisional 六组列，`src/bench/verdicts.py` 提供闭集校验与三态判定，`list_verdicts()` 可按 subject 查趋势。

壹座侧今天与之相接的只有一个方向：`lib/bench-proposal-client.js`（提案提交）和 `server/bench-ops-mcp.js`（工单/运行回写）。两者都是写；读一个都没有。`TuningPage` 读的是本地 SQLite `skill_candidates.eval_report`。

这个 change 的落点全部是既有的两个文件 + 一个新 REST 读路由 + 一个 React 读区，不新建服务。

## Goals / Non-Goals

**Goals**

- 主人一屏看到「我的对象最新结论 + 是否可晋升」。
- 舰队回合能把「用了哪把尺、判成什么」回写上去。
- 三态结局在两侧只有一个词。

**Non-Goals**

- 不做评测执行（评测在知验台侧，本 change 只读结论）。
- 不把 `skill_candidates.eval_report` 迁走（它是本地原件，台账只存结论行）。
- 不做跨对象排名或分数换算。

## Decisions

### D1 — 加进既有 stdio 服务器，不新建 MCP 入口

`server/bench-ops-mcp.js` 已经承载 `bench_work_order_*` / `bench_run_report`。再开一个服务器意味着第二份 `envRefs`、第二份脱敏、第二个 pack 接线点。

**代价**：服务器文件变大。**收益**：一个岗位只装一个 server，凭据只解析一次。

替代方案（独立 `bench-verdict-mcp.js`）否决：与 `add-bench-ops-tools` 的 proposal 明确写下的「不新建第二个 MCP 入口」冲突。

### D2 — 读工具返回对端原样，不做本地归一

`provisional` 由对端算（它读取自己的校准结论行）；`outcome` 三态原样透传。

**为什么不在本地算**：判官可信度需要读校准结论，而知验台已经有一条从结论推导的路径（`verdicts.provisional`）。本地再算一次就产生第二权威，两者迟早不一致。这正是 `add-eval-verdict-ledger` 在 bench 侧消灭的那个病。

### D3 — 回写新字段全可选，旧签名零变化

`bench_run_report` 加五个可选字段。不传时走原路径。

**为什么不用新工具**：调用方（舰队 pack 的岗位提示词）已经在用 `bench_run_report`；加一个 `bench_verdict_report` 会让「回写」这件事有两个出口，而岗位只知道其中一个。

### D4 — 记分卡读路由按账号可见范围过滤

`GET /api/tuning/verdicts` 返回当前账号可见对象的结论。可见范围复用既有的 pack/preset 归属逻辑（`skill_candidates` 与 `custom_presets` 都按 owner 过滤）。

**不做的事**：不返回该账号无权看的对象的结论——即使是聚合数字。一个「你的对象 A 变好了」旁边出现别人对象的计数，比不呈现更糟。

### D5 — 空态给下一步，不给「暂无数据」

沿 `domain-next-actions` 既有纪律：零对象时呈现「你还没有可评测的对象」+ 通往创建/安装的真实入口。一个通用空态会把「你走错地方了」和「你还没开始」混成一句话。

## Risks / Trade-offs

- **[对端读面未上线时，记分卡是空的]** → 客户端按 404 如实报「该面未上线」并在 UI 区分于「没有结论」。两侧须同片，落地顺序写在 tasks。
- **[新增三个读工具扩大工具面]** → 全部只读、按域授权、复用既有 token；工具零本地持久化。
- **[`bench-ops-mcp.js` 变大]** → 可接受；拆分的时机是它再长出第三个域（编排、评测、账务），现在拆是提前抽象。
- **[记分卡读到旧结论当作最新]** → 返回 `as_of` 与结论产生时间，read 面标注；不缓存。

## Migration Plan

1. `lib/bench-ops-client.js` 加三个读函数 + `transport=` 注入缝；契约测试先绿（假对端）。
2. `server/bench-ops-mcp.js` 注册三个工具；`bench_run_report` 加可选字段。
3. REST 读路由 + React 读区。
4. 两侧同片验证：对端未上线时 404 如实报错；上线后能读到真结论。
5. 回滚：三个工具只读、可整段删除；回写新字段全可选，删掉不影响旧调用方。

## Open Questions

无。UI 落点若要改到别的区，形状不变，不影响本设计的任何决策。
