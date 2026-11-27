# Design

## Context

动机见 `proposal.md - Why`。塑造方案的现状事实（均实读代码/spec）：

| 事实 | 证据 |
|---|---|
| 诊断已产出「结论+证据+一条动作」，但动作只是指针 | `openspec/changes/fleet-failure-diagnosis/specs/fleet-failure-diagnosis/spec.md`（Requirement: 每类失败给出人读结论与动作） |
| 结构正本与差分已就绪 | `lib/team-structure.js`：`TeamStructure`/`validateTeamStructure`/`diffTeamStructure`/`membersFromLive`（22/22 测试） |
| 现役成员行 shape：flat 列（id/title/parent_id/target_kind/target_id/cadence/model/…） | `server/routes/fleets-db.js` INSERT 列 |
| 架构师 `fleet_draft`/`fleet_apply` 已存在，ops 词汇 `add/update/pause/resume/remove`，apply 带 revalidate+漂移拒绝 | `server/fleet-architect.js`；`agent-fleet-architect` |
| 批准走 owner-inbox，批准行为按 itemType 定义 | `server/owner-inbox.js`（approvedEffect） |
| 岗位是一等对象、按 cadence 物化、有 organs（五器官/章程） | `agent-fleet-core`、`role-system` |
| 团队执行由一个岗位常驻按节奏跑，不新起进程 | `agent-fleet-core`；invest-team-forge 三岗先例 |

## Goals / Non-Goals

**Goals**

- 把「诊断出的结构病灶」自动变成一份**可批准、可复算**的结构修复差分，闭环到落地与复验。
- 修复派生是**纯函数**：同一诊断+同一现役结构 → 同一草稿；每类 `error_kind` 只允许一组结构动作。
- 零第二写路径：走既有 `fleet_draft`→批准→`fleet_apply`。
- 管理者工具面结构性窄化：无 approve/publish/cast/apply。

**Non-Goals**

- 不做实时作战指挥/派活（管编制不管作战）。
- 不依赖也不改动 3.x「架构师 desired-state 翻转」——本能力把 diff 渲染成既有 ops 形态送进 `fleet_draft`。
- 不新增诊断判据（消费既有 `fleet-failure-diagnosis`）。
- 不改成员写入、调度、计费语义。

## Decisions

### D1 · 管理者是一个「岗位」，不是新服务

**选择**：以团队里一个节奏岗（cadence 驱动的 fleet post）实现，复用 fleet post/cadence/organs/记忆。产出写既有草稿/提案池。

**为什么**：`agent-fleet-core` 已把岗位建成一等对象、节奏物化为任务；`invest-team-forge` 已证明「一组岗位锻团队」可行。新起进程只会再造一个需要被看管的真相与额度。

**否决**：独立 daemon / 独立 CronJob（第二调度器，违背既有约束）。

### D2 · 修复 = `diffTeamStructure(live, desired)`，desired 由诊断映射而来

**选择**：纯函数 `repairDraft(diagnosis, liveStructure)`：
- `liveStructure` = `{ core: {members: membersFromLive(liveRows)} }`（现役→正本形态）。
- 对每条诊断按其 `error_kind` 施加**白名单结构动作**到目标成员，得到 `desired`：
  | error_kind | 允许动作（只动这些键） |
  |---|---|
  | `budget` | `model`→同族更省档；`fallbackModel`→补一个额度充裕模型；`effort`→降档 |
  | `timeout` | `cadence.turnTimeoutMs`→上调；或 `model`→换更快档 |
  | `model_upstream` | `fallbackModel`→补；或 `model`→换可用上游 |
  - 动作目标（改哪个岗、换成什么模型）SHALL 由诊断证据里的字段决定（失败岗、额度占用、模型册），MUST NOT 凭空填。
- 输出 `diffTeamStructure(live, desired)` 的变更为修复草稿。

**为什么**：变更 ① 已提供正本/差分/live 桥，复用即「同一对象上的纯函数」，不引入第七套表示。白名单动作让「修复来自诊断、不是自由发挥」可机检。

**否决**：让 LLM 直接编一份新团队（不可复算、无法证明来自诊断）。

### D3 · 渲染成既有 ops 送进 `fleet_draft`，不依赖 3.x

**选择**：把 D2 的 `{adds,updates,removes}` 渲染成既有 `members[].op` 形态（`update` 带 `model/fallbackModel/cadence` 等），调既有 `fleet_draft` 得校验+diff+成本预估；主人批准后 `fleet_apply`。

**为什么**：`fleet_draft`/`fleet_apply` 已上线且带 revalidate+漂移拒绝；把 diff 降格成它的 ops 表示，本能力就**不依赖** 3.x 的 desired-state 翻转，也不新写面。ops 是 diff 的有损外向表示（变更 ① 的设计 D3 已确立这一关系）。

**否决**：要求架构师先吃 desired-state（依赖未完成的 3.1，扩大风险）。

### D4 · 「证据不足不提案」

**选择**：诊断无对应 `error_kind` 证据、额度表读不到、或白名单动作无法确定目标（如无候选模型）时，输出 `{ok:false, reason}` 而非空差分或猜测修复。空差分（无需修）与「无证据」是两态，文案不同。

**为什么**：对应 `fleet-failure-diagnosis`「未知类别不猜测」与 `criterion-must-fire-on-real-data`：一条不来自事实的修复比没有修复更危险。空差分 ≠ 无证据，必须可区分。

### D5 · 落地后复验是义务，三态如实

**选择**：修复落地后的下一窗口，重读同 `error_kind` 分组计数，输出 `improved | unchanged | insufficient-evidence` 三态，附前后计数。MUST NOT 在 `unchanged`/`insufficient-evidence` 时写「已修复」。

**为什么**：避免「提了就算修好」的假闭环；这是本能力与「只出建议」的读面的根本差别。

### D6 · 工具面结构窄化 + 可回滚

**选择**：管理者岗位 `allowTools` 仅含诊断/回合读 + `fleet_draft` + 提案写；`fleet_apply`、`approve`、`fleet_spec_read` 之外的 publish/cast 禁止。回滚 = 以修复前的 `TeamStructure` 作为目标再走一次 draft/apply（上一版结构可读）。

**为什么**：与 `agent-fleet-architect` / `invest-team-forge` 同款「未批准不落库由工具面保证」。回滚走同一车道，不新增手工改行路径。

## Risks / Trade-offs

- **白名单动作映射过窄，覆盖不到所有失败** → 缓解：只覆盖 budget/timeout/model_upstream（96%）；其余如实「无提案」，不硬凑。
- **额度/模型册证据缺失** → D4 显式「无证据」，不猜。
- **复验窗口内样本太少** → 三态含 `insufficient-evidence`，不冒充结论。
- **渲染 diff→ops 的有损性**（如 pause/resume 有 live 语义）→ 本能力的修复只动 model/fallback/effort/cadence.turnTimeoutMs，均映射为 `update`，不涉及 pause/resume。
- **管理者与主人争写** → 全部经 diff+批准，管理者无 apply 面。

## Migration Plan

1. 新增 `lib/fleet-ops-manager.js`（纯函数 `repairDraft` + `verifyOutcome`）+ 单测；零调用方改动。
2. 新增管理者岗位种子（fleet 模板）与工具面窄化声明；不自动安装。
3. 接入既有 `fleet_draft`/`fleet_apply`/owner-inbox（渲染修复为 ops，走批准）。
4. 回滚：能力是纯加；停用岗位即停，无迁移无残留状态。

## Open Questions

- 修复草稿的地址（修复标识）沿用既有 proposal/turn id，还是新起一个 `repairRef`？倾向复用既有 id，落地前不新造地址。
- 复验窗口取多久（与 cadence 周期挂钩）？可在实现时以「≥1 个 cadence 周期」起步，不做新配置面。
