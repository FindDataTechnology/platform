# tide-bigcard-harness-fallback Specification

## Purpose
TBD - created by archiving change tide-bigcard-harness-fallback. Update Purpose after archive.

## Requirements

### Requirement: pull 槽位按小时窗选 harness

`lib/harness-ladder.js::pickHarnessForWindow` SHALL 是 push 轮级与 pull 槽位共用的单一规则。
primary 小时窗 nearFull 时 MUST 沿 priority 选第一个 `creds[name] === true` 且有窗余量的 harness；
没有可切换项时 MUST 返回 primary。`tide-slot-worker.mjs::harnessForSpawn` SHALL 每次派 lane 前读
`harness.json` 并查 `session_budget` 近 1 小时按 agent 计数，`FACET_HARNESS` 显式覆盖最高；
`tide-drive.mjs::roundHarnessChoice` MUST 委托同一纯函数，creds MUST 覆盖全部候选。

#### Scenario: A1 cdp 小时窗接近上限 → 槽位切到下一个有余量的 priority harness

- **WHEN** `priority=["doubao-cdp","doubao-acp","codex-acp"]`，
  `perHarnessPerHour={doubao-cdp:140,doubao-acp:140,"codex-acp":"unlimited"}`，
  cdp 近 1h 已开 138 个、doubao-acp 0 个，且 doubao-acp 凭据可见
- **THEN** `pickHarnessForWindow` 返回 `"doubao-acp"`；`harnessForSpawn` 返回 `"doubao-acp"`

#### Scenario: A2 未满回归与显式覆盖

- **WHEN** cdp 近 1h 已开 10 个（< cap-2）
- **THEN** 返回 primary `"doubao-cdp"`；若 `env.FACET_HARNESS="custom-lane"`，MUST 原样返回 `"custom-lane"`

#### Scenario: A3 所有备胎无窗/无凭据 → 返回 primary

- **WHEN** primary nearFull 且 priority 中其它候选均 nearFull 或 `creds[name] !== true`
- **THEN** 返回 primary `"doubao-cdp"`，由 admit 如实拒绝

#### Scenario: A4 别名与边界

- **WHEN** 配置 priority 用旧别名 `doubao/claude`，台账 agent 为 canonical `doubao-cdp/claude-acp`；
  或 cap=2 且 opened=2；或 `"unlimited"` 且 opened 极大
- **THEN** 别名归一后计数仍生效；cap=2 在 opened=2 时算 nearFull；`"unlimited"` 永不 nearFull

### Requirement: 大卡在 doubao-cdp 饱和时溢出兜底池

`scripts/lib/harness-tiering.mjs::applyBigCardCapacityFallback` SHALL 仅在大卡解析到 `doubao-cdp` 且
cdp 小时窗 nearFull 或 live 达 `perHarness["doubao-cdp"]` 时，改派到 `pool.members`（默认
`["codex-acp","claude-acp"]`）。池成员合计 live ≥ `pool.maxLive`、候选满窗或不可用时 MUST 跳过；
命中时返回带 `capacityFallbackFrom`/`capacityFallbackReason` 的结果，未命中 MUST 原样返回。

#### Scenario: B1 大卡在 cdp 满窗时溢出到 codex/claude 池

- **WHEN** 大卡解析到 `doubao-cdp`，cdp 近 1h 开窗 139/140，兜底池 live=0、maxLive=8，
  `codex-acp` 可用
- **THEN** 返回 `harness="codex-acp"`、`capacityFallbackFrom="doubao-cdp"`；
  若 `codex-acp` 不可用且 `claude-acp` 可用，则返回 `"claude-acp"`

#### Scenario: B2 兜底池合计满 8 → 不溢出

- **WHEN** 同 B1，但 `liveByHarness={"codex-acp":3,"claude-acp":5}`（合计 8）
- **THEN** 不改派，返回 `"doubao-cdp"` 原结果

#### Scenario: B3 小卡 / 未饱和 / 非 cdp 不受影响

- **WHEN** `big=false` 或 `openedInWindow["doubao-cdp"]=10` 或 `harness="doubao-acp"`
- **THEN** 返回原对象（逐值不变）

### Requirement: 卡级 harness 单次解析与模型跟随

`scripts/tide-run-backlog.mjs` SHALL 每卡只解析一次有效 harness，并在 claim、admit、执行与
deadline 共用同一结果；只在真正放行派发时记录 `task.harness_capacity_fallback`。当最终 harness
与 lane 不同时，卡模型 MUST 使用目标 harness 的 config model 或 smart model，不得沿用 lane 的豆包模型。

#### Scenario: B4 模型跟随兜底 harness

- **WHEN** 最终 harness 为 `codex-acp` 或 `claude-acp`，`config.models` 分别为
  `deepseek-flash` / `fable`，lane 的 `facetModel` 为 `DeepSeek V4.1 Flash`
- **THEN** 传给 `facet chat` 的 `--model` 为对应 harness 的模型，而非 lane 的豆包模型

### Requirement: claude-acp + codex-acp 兜底池合计 live 最多 8

`facet/cli/harness-config.mjs` SHALL 校验 `limits.perHarnessPools`（`{poolId: {members, maxLive}}`），
`harnessPoolFor` 返回归一后的 `{ id, members, maxLive }` 或 null。`lib/wave-ledger.js::admitSession`
SHALL 接受可选 `harnessPool`：当 `agent` 属于成员时，在同一 IMMEDIATE 事务内统计成员 live 行数，
`liveForPool >= maxLive` 时 MUST 以 `max-harness-pool-live` 拒绝并落拒绝行。非成员不受池限制。
`tide-run-backlog.mjs` SHALL 对所有 `claude-acp`/`codex-acp` admit 传入该池配置。

#### Scenario: C1 池第 9 个成员被拒，关闭后可再进

- **WHEN** `harnessPool.members=["codex-acp","claude-acp"]`、`maxLive=8`；已 admit 3 个 codex 与 5 个 claude
- **THEN** 第 9 个（任一成员）admit 返回 `{ok:false, reason:"max-harness-pool-live"}`，
  `session_budget_refusals` 新增一行；关闭 1 个成员后，再 admit 返回 `{ok:true}`

#### Scenario: C2 非成员不受影响（配额互斥）

- **WHEN** 同 C1 池已满，admit 一个 `agent="doubao-cdp"`
- **THEN** admit 成功（不被池拒绝）

#### Scenario: C3 配置可读写且 strict 校验通过

- **WHEN** `harness.json` 写入
  `limits.perHarnessPools={"big-card-fallback":{"members":["codex-acp","claude-acp"],"maxLive":8}}`
- **THEN** `loadHarnessConfig` 保留该段，`harnessPoolFor` 返回 `{id, members, maxLive}`；
  未知 `limits` key 或非法 pool 值被 `validateHarnessPrefs` 拒绝
