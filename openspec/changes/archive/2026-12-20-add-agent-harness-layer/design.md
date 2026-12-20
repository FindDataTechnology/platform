# Design: add-agent-harness-layer

## Context

harness 决策今天在 dispatch 侧由 `scripts/tide-run-backlog.mjs:3386 resolveCardHarness` 收敛：
卡声明（`tide.harness` :3388）→ `tierHarnessForCard`（`scripts/lib/harness-tiering.mjs`，
sibling 1.3 已落地）与岗位偏好 `rolePreferenceFor`（`scripts/lib/role-preference.mjs:58`）
按「tiered 为声明或大卡保护(claude)则用 tiered，否则用岗位偏好」收敛
（即 卡声明 > 大卡保护 > 岗位偏好 > 档位兜底）；
run 级另有 `scripts/tide-drive.mjs:191 harnessForRound`（整批同值）。
`server/tide-task-plan.js:82 TIDE_CARD_HARNESS_FIELD` 为卡字段常量。agent（岗位）层缺失：
`.facet/pack/tide-coding-roles/tide-proposer/pack.json` 的 `agent` 只有 `{id, name}`，
但同一 pack 声明了 `fd-memory`/`blueprint-author` MCP。doubao ACP stdio-only 与 http MCP
的形态冲突（carrier 1.8 已立案）说明岗位能力确实对执行器有要求，而这个要求今天无处声明。
卡级 `model_mismatch` 校验已存在（`normalizeTaskPlan`），agent 级没有。

关键代码锚点：
- `scripts/lib/harness-tiering.mjs` / `scripts/tide-run-backlog.mjs:3386` — sibling 1.3 的卡级体量分层与最终解析
- `lib/pack-manifest.js` — pack manifest 校验入口
- `scripts/tide-run-backlog.mjs:4000,3481` — `admitSession` 调用与死线 `DEFAULT_TURN_MS`

## Goals / Non-Goals

**Goals**
- 纯函数 `resolveAgentHarness` 固定优先级：卡声明 > agent 声明 > tiered > run 默认，
  返回 `{harness, via, model}`；`tiered` 可为 null（sibling 未落地时降级）。
- pack `agent.harness` 与 `agent.model_family` 可选声明，非法名称或模型族错配硬拒。
- dispatch 用最终生效 harness 记预算与死线，日志带 `(via)` 来源。

**Non-Goals**
- 不改 `harnessForRound`（run 级溢出保持现状）。
- 不改卡级 `files/harness/priority` 强制声明（已有 `normalizeTaskPlan` 护栏）。
- 不做 agent 强制锁死执行器——卡声明可覆盖。

## Decisions

### D1: 固定优先级，卡声明永远赢
`resolveAgentHarness` 依次检查 `card.harness` → `agent.harness` → `tiered` → `run`。
卡声明优先延续现有语义（sibling `add-harness-tiering` 也钉住「声明永远赢」），
agent 声明只填「卡未声明」这一空档（carrier 基线多张卡未声明 harness，详见 notes/review.md 对拍）。

### D2: model_family 属于 harness 的校验在解析期做
`fable/opus/sonnet → claude`，`qwen/doubao → doubao`。在 `lib/pack-manifest.js` 解析期硬拒，
与卡级 `normalizeTaskPlan` 的 `model_mismatch` 同语义——不让错配活到派发时才 1 秒死。

### D3: 纯函数与 IO 分离
`resolveAgentHarness` 不读 manifest、不读 db、不读 env，全部由调用方注入；
`node --test` 用普通对象覆盖四个分支与错配分支。

### D4: 预算与死线跟随最终值
`admitSession` 的 `agent` 与 40/20 分钟 fallback 使用 `resolveAgentHarness` 结果，
避免 agent 层路由到 claude 却把预算记到 doubao 导致小时窗统计失真（sibling 同问题）。

## Risks

| Risk | 风险与缓解 |
|---|---|
| agent 声明把大量卡改道 claude，成本上升 | 字段可选，只有显式声明的 pack 受影响；卡声明/体量分层仍可覆盖 |
| 与 sibling `add-harness-tiering` 优先级冲突 | 明确顺序 card > agent > tiered > run；`tiered=null` 时自然降级 |
| 模型族表过期（新模型上线被误拒） | 表集中在 pack-manifest 校验处，报错点名字段与合法值；本 change 只做静态表 |
| 岗位声明 MCP 但 harness 不支持 | 本 change 只提供声明位与路由，不验证 MCP 形态（1.8 `add-doubao-mcp-parity` 负责） |

## Migration

- 现有 pack 零改动：`agent.harness`/`model_family` 缺省时 `resolveAgentHarness` 退化为
  card > tiered/岗位偏好 > run（与今天完全一致）。
- 需要能力路由的 pack 在 `agent` 块加 `harness: claude` 与可选 `model_family: fable`。
- 无 ledger schema / event kind / 数据库迁移。
