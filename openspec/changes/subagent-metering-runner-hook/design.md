# Design

## Context

子会话计量在 cell 路径已经闭环（见 `runtime-profile-tiers-and-subagents` 5.1/5.2）：

- 表：v154 `subagent_usage_events`（`db.js:2041`），列含 `parent_session_id` / `parent_turn_id` / `child_session_id` / `agent_id` / `pack_id` / `outcome` / `model` / `attribution_source` / prompt/completion/total tokens。
- 落账：`server/dsh-events.js:457` 调 `recordSubagentUsage()`（`server/usage-telemetry.js:86`）；归属键经 `linkSubagentChild()`（`:430`）登记、`captureSubagentChildTurn()`（`:435`）截获。
- 归因：`lib/subagent-metering.js` `resolveParentIdentity()` 优先级 upstream descriptor → dispatch 链接 → none（空键、source none、行不丢）。

缺口在 runner A2A 路径：`agent-runner/` 没有子会话落表挂钩，runner 回合写的是本地内存态登记表 + fleet 事件，不写 cell `app.db`。runner 的 `tasks` 登记表按 agentKey 且为内存态，天然不适合当历史账本——这与 cell 路径的判断一致。

## Goals / Non-Goals

**Goals:**

- runner 路径子会话回合进入与 cell 路径**同一张表、同一 recorder、同一归因口径**。
- 父行只计父会话自身；子会话花费独立成行，无双算、无并表。
- 上报 / 落账失败隔离，不影响回合执行。
- 真机双读数可对账：3 子行非 null 父反链、真实 agent、`outcome=ok`，同 `turn_id` Σtoken 对得上。

**Non-Goals:**

- 不新增第二张计量表、不重定 token 口径。
- 不在 runner 侧落历史账本（保持内存态 + 上抛）。
- 不接外部 harness 子代理计费；不改 runtime-profile 档位轴。

## Decisions

### D1 · runner 只上抛，不持账本

runner 子会话回合收尾时，把子回合事件（session/turn 标识、tokens、model、outcome）与归属键打包上抛到平台计量通道；落表仍由平台侧 recorder 写 cell `app.db`。理由：runner 登记表是内存态、按 agentKey 回收，让它当账本会产生第二个账本且无法对账。

### D2 · 复用既有 recorder 与归因三路径

接收通道直接复用 `recordSubagentUsage()` 与 `resolveParentIdentity()`，不另写落账逻辑。归属键来源沿用：upstream `subagent/descriptor` 父身份优先（不可伪造）→ runner 派发时登记的 dispatch 链接 → none（空键 + warn，行不丢）。runner 派发子代理时需要把父会话 / 父回合标识登记进 dispatch 链接，形状同 cell 路径 `linkSubagentChild`。

### D3 · 父行不并子 token

runner 路径父回合 `pack_usage_events` 行只计父会话自身；子会话 token 只出现在子行。双读数判据：Σ(子行 total_tokens) + 父行 total_tokens 与 provider / usage_telemetry 侧真数一致。

### D4 · 失败隔离

上报通道与 recorder 内部 try/catch：网络 / DB 写入失败 MUST NOT 抛进父回合或子代理执行；落账缺口在日志 / warn 点名子会话标识，子回合事件不静默吞掉。

### D5 · 与档位轴解耦

本 proposal 只补计量覆盖面，不依赖 runtime-profile 任何档位取值；`subagents: 0` 的档位不派发子代理，自然不产生子行。

## Risks / Trade-offs

| 风险 | 缓解 |
|---|---|
| runner 上抛事件丢字段（缺归属键 / token）→ 子行归因落到 none | 上抛 schema 在校验层点名缺键；dispatch 链接在派发时确定性写入；none 行 warn 可追溯 |
| 父行与子行 token 双算或漏算 | D3 父行不并子 token；双读数真机对账作为交付判据，不以"看起来有行"为准 |
| 落账失败拖垮回合 | D4 隔离：上报 / 落账失败不抛进执行链 |
| runner 与 cell 两条落账口径漂移 | 复用同一 recorder / resolver，不复制落账逻辑；合同测试对两条路径共用断言 |

## Migration Plan

1. 先在 runner 侧补子会话回合事件 + 归属键上抛接缝（可单测：合成子回合事件序列，断言上抛包带父反链与 token）。
2. 平台接收通道接线复用 `recordSubagentUsage()`；补父行不并子 token 的隔离合同测试。
3. 真机双读数对账：目标非主用户 cell 真跑一次 3 子代理 fan-out，核 3 子行反链 / agent_id / outcome 与同 turn Σtoken。
4. 回滚：断开 runner 上抛通道即回到现状（runner 不落子会话表）；v154 表纯追加，无需反向 DDL。

## Open Questions

- runner 上抛走既有 fleet 事件通道还是新增计量专用通道，需在实现时按既有事件接缝取舍；两条都要保证归属键不丢。
- runner 派发的子代理其 `agent_id` / `pack_id` 取派发 descriptor 还是 runner 登记项，需与 cell 路径口径对齐后定。
