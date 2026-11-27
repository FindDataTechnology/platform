# Proposal

## Why

四个判定台账（`turn_claims` / `member_turn_events` / `decision_items` / `fitness_runs`）各自都守同一套纪律——闭集词表、未知不得折成零、`inconclusive` 不许折成 fail——但**没有一条边把它们连起来**。「这次活干得好不好」没有落点：一次回合结束后，它的产出和判定之间的关联只存在于某个人的记忆里。

更具体的是，这条边在**对端根本不存在**：

- 壹座客户端 `lib/bench-ops-client.js` 认真拼好了 `body.verdict` 并做了 all-or-nothing 校验，`POST {domain}/runs` 发出去；
- 知验台的 `record_run` 处理器里 `verdict` 出现 **0 次**——它连看都不看；
- 知验台自己在 `src/web/routes/distribution.py` 的 verdict 台账段落写明：**「no route here creates a verdict」**。

所以今天的真相不是「结合不深」，是**外部进程没有任何途径写入一条 verdict**。读面有、写面没有，客户端跑在图的前面。

## What Changes

- **回合成为判定的主语**：`turn_ref`（`driver:source:run_id:turn_id`）是运行脊柱。判定、产出引用、拍板引用全部挂在它上面，不再各自维护一套时间线。
- **判定由运行时写，不由 agent 自觉写**：每轮回合收尾时由运行时发起回写；`server/bench-ops-mcp.js` 里那个「agent 想调就调」的路径退为人工补录通道。不写不再等于「这一轮不存在」。
- **幂等键不再是 agent 记得的 round**：`runner_ref` 由 `turn_ref` 派生，重放同一回合幂等；agent 自报的 `#<round>` 不再能决定账上出现哪一行。
- **可变字段不放只追加表**：`bench_run_id` 落在 `turn_claims`（该表就是为每次尝试的可变记账而存在）；`member_turn_events` 保持只追加（导出按自增 id 增量，UPDATE 永不重发）。
- **回执必须证明结论落了**：`bench_run_report` 的返回 SHALL 区分「运行入账」与「结论入账」；结论未落时 MUST NOT 报「已记入台账」。
- **拍板带判定引用**：`decision_items.ruling_evidence` 结构化承载 verdict 引用，拍板行不再是一段自由文本。
- **BREAKING（仅客户端契约）**：结论身份字段增加 `ruling_domain_path` 与 `ruler_derived_from`（可空，但出现即必须整组出现）。

**跨仓边界（本 change 只覆盖壹座侧）**：verdict 的真实写路由、以及「把不同 agents / 客户加入某个同类定义域」的接纳抽象，住在知验台（law-bench）。它们作为**companion change** `bind-verdict-write-to-domain-admission` 在 law-bench 的 openspec 根下交付。本 change 依赖它，不复制它——跨仓 delta 在本仓 archive 时会静默消失，这是已记录的坑位。

## Capabilities

### New Capabilities

- `fleet-turn-verdict-binding`: 回合地址作为判定脊柱——每轮由运行时回写、幂等键由 `turn_ref` 派生、判定身份与产出引用挂在回合上、未写与判不出可区分、拍板行携带判定引用。

### Modified Capabilities

- `bench-verdict-tools`: 「回写通道携带结论身份」一条改为——回执 SHALL 区分运行入账与结论入账，结论未落时必须如实报错；身份字段增加尺子所属域路径与 fork 血统。

## Impact

- **代码（paas）**：`lib/bench-ops-client.js`（回执解析与结论身份字段）、`server/bench-ops-mcp.js`（工具描述改为补录通道）、`server/cron-runner.js` 或回合收尾 seam（运行时回写调用点）、`lib/turn-claim-store.js`（`bench_run_id` 列）、`server/routes/fleets-db.js`（`member_turn_events.artifact_refs` 与 `decision_items.ruling_evidence` 的结构化约定）。
- **数据库（paas，SQLite，全部 additive）**：`turn_claims.bench_run_id TEXT`；`member_turn_events.artifact_refs TEXT`。存量行 null 读作「本轮没有产出引用」，不回填、不迁移。
- **代码（law-bench）**：**本 change 零改动**；由 companion change 交付写路由与接纳抽象。
- **既有行为**：无 `BENCH_URL`/`BENCH_CONSUMER_TOKEN` 的部署（含桌面版与本地开发）行为逐字节不变——回写是整段跳过并记一条诚实「未配置」事实，不是失败。
- **测试**：回执区分（结论落 / 结论被丢 / 对端 404）、幂等（同 `turn_ref` 重放不增行）、未配置跳过、可变字段不落只追加表。
