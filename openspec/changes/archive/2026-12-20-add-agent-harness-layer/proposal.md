---
story: none
story_exempt_reason: "纯工具/测试基建：agent 级 harness 声明=编制/调度机制面（岗位能力与执行器匹配），产品故事由 tide 蓝图另行承接"
---
# Proposal: add-agent-harness-layer

## Why（数据）

- **agent 块没有 harness 声明位**：盘上 `.facet/pack/tide-coding-roles/tide-proposer/pack.json`
  的 `agent` 只有 `{id, name}`（tide-proposer / 提案岗），`mcpServers` 声明了 `fd-memory`
  与 `blueprint-author`。harness 只在**run 级**（`scripts/tide-drive.mjs:191 harnessForRound`）
  和**卡级**（`scripts/tide-run-backlog.mjs:3386 resolveCardHarness`：卡声明 `tide.harness`
  :3388 → `tierHarnessForCard`（`scripts/lib/harness-tiering.mjs`）→ 岗位偏好
  `rolePreferenceFor`（`scripts/lib/role-preference.mjs:58`）；
  `server/tide-task-plan.js:82 TIDE_CARD_HARNESS_FIELD` 为卡字段常量）决定，中间缺一层
  「岗位/pack 要求哪个执行器」的声明面。
- **能力/ACP 形态不匹配会在下线静默丢工具**：同一 pack 声明的 MCP 是 http 形态；
  doubao ACP 通道 stdio-only，http MCP 在该 lane 过不去（本 carrier 的 1.8
  `add-doubao-mcp-parity` 已立案）。agent 级若能声明 `harness: claude` + `model_family: fable`，
  派发前就能按岗位能力路由，而不是等卡到 worker 手里才发现工具缺失。
- **model 与 harness 错配会 1 秒死**：既有实证 `model_mismatch`（fable 发给 doubao 秒挂）
  已被 `normalizeTaskPlan` 拒收，但那是**卡级**护栏；agent 级没有同样的校验面。
- **负向对照**：今天一张未声明 harness 的卡即使由 tide-proposer 执行，也只看 run 级/体量分层；
  agent 声明的 `fd-memory` 能力要求完全不参与决策——在「卡未声明」这一真实场景
  （carrier 基线存在多张未声明卡，对拍见 notes/review.md）必然触发，不是假设。

## What Changes

1. **纯函数 `resolveAgentHarness({ card, agent, tiered, run })`**（新文件
   `scripts/lib/agent-harness-layer.mjs`，无 IO）：优先级固定
   **卡声明 > agent 声明 > 体量分层 > run 默认**，返回 `{harness, via, model}`，`via ∈
   {card, agent, tiered, run}`。`tiered` 由 sibling `add-harness-tiering` 提供（已落地：
   `scripts/lib/harness-tiering.mjs::tierHarnessForCard`）；传入 `null` 时函数仍能工作。
2. **agent 块新增可选 `harness` 与 `model_family`**：`harness` 必须是已知 harness 名；
   `model_family` 必须属于该 harness 的模型族（fable/opus/sonnet 属 claude，qwen/doubao 属 doubao）。
   非法组合由 `lib/pack-manifest.js` 校验硬拒（`model_mismatch` 同语义）。
3. **dispatch 接线**：在 `scripts/tide-run-backlog.mjs:3386 resolveCardHarness` 内把 agent 层
   插在卡声明之后、既有 tiering/岗位偏好链之前——卡声明 > agent 声明 > 既有
   `tierHarnessForCard`/`rolePreferenceFor` 兜底（大卡 claude 保护与岗位偏好零回归）；
   日志沿用既有 `harness=<name>(<via>)` 格式（:3452），新增 `via=agent`；
   `admitSession`（:4000 调用）的 `agent` 与死线 fallback（`DEFAULT_TURN_MS` :3481）跟随最终生效值。
4. **不做**：不改 `harnessForRound` 溢出路由；不自动发现新 harness；不改卡的 `priority/files` 强制声明
   （那是 `normalizeTaskPlan` 既有护栏）；agent 声明可被卡声明覆盖，不做「agent 强制锁死」。

## Impact

- 代码面：`scripts/lib/agent-harness-layer.mjs`（新）、`scripts/test-agent-harness-layer.mjs`（新）、
  `lib/pack-manifest.js`（agent 字段校验）、`scripts/tide-run-backlog.mjs`（优先级接线与日志）。
- 行为面：所有既有卡（无 agent 声明）零变化；仅当 pack agent 块显式加 `harness` 时，
  未声明卡才改走 agent 指定执行器。
- 基线锚点：本轮复验基线 `599f63999483517f5f52798287ffaf1b12e33da3`（早期立账先后写
  `ee60c2e08d06363da29feaeefd2b774587ba5482`、`15b9404c561191da6bb68832c1421a9827e00147`、
  `12fc1f0bba7fb1ab6466c2371139f3f9312fe1ab`、`940a44e0dc86cb0d13b0f0766815538c4e436259`、
  `83c8a046a00231500814176ca554d49fb71afd67`、`96fbd956365b4e99b99cf87f6e324402231ad1eb`，
  均已不在本分支 HEAD，以复验值为准）；
  复验锚点仍成立：`git grep -n 'harnessForRound' HEAD -- scripts/tide-drive.mjs` → :191、
  `git grep -n 'TIDE_CARD_HARNESS_FIELD' HEAD -- server/tide-task-plan.js` → :82、
  `git grep -n 'function resolveCardHarness' HEAD -- scripts/tide-run-backlog.mjs` → :3386、
  `git grep -n 'tide.harness' HEAD -- scripts/tide-run-backlog.mjs` → :3388、
  `git grep -n 'model_mismatch' HEAD -- server/tide-task-plan.js` → :401（卡级护栏，agent 级无同语义面）。
  早期提案引用的 `cardHarness`（:3223）已随 `tide-harness-accounting-per-card` 重构为
  `resolveCardHarness`，本 change 以新锚点为准。盘上 pack.json 的 agent 块仅 `{id, name}`，
  代码锚点以该基线 `git grep` 为准（pack.json 在
  `.facet/` 本地未跟踪，不能从 HEAD 取）。

## 判据

- `node --test scripts/test-agent-harness-layer.mjs` rc=0，覆盖：① 卡声明 claude 压过 agent doubao；
  ② 卡未声明 + agent claude 压过 tiered doubao；③ 三层全缺 → run 默认；
  ④ agent 声明 `model_family: fable` + `harness: doubao` → 校验拒绝（负向对照）。
- `node --test lib/pack-modules.test.js` rc=0 不回归。
- `npx openspec validate add-agent-harness-layer --strict` rc=0。
