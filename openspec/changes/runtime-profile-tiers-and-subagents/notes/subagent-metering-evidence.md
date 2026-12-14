# 子会话计量双读数验收（5.3）

状态：**BLOCKED_ENV / EXTERNAL（真机 fan-out 未达成，对账未完成）**。5.3 不勾；未造任何子行。落表/归因/隔离合同由单测覆盖（见下），单测绿不冒充真机。

## 已在本机验证（合成事件序列，非真机）

复跑：`node --test scripts/test-subagent-metering.mjs` → tests 8 / pass 8 / fail 0。

- 表结构：迁移 v154 建 `subagent_usage_events`（父会话/父回合/子会话、归因来源、prompt/completion/total tokens、model、outcome）。
- 子行独立落账：一个子会话回合一条子行，`total_tokens = prompt + completion`；父行留在 `pack_usage_events`，不携带、不合并子会话 token（无双算、无并表）。
- 归因三路径（`lib/subagent-metering.js` `resolveParentIdentity`）：upstream descriptor 父身份优先 → dispatch 派发链接 → none（键为空、source `none`，行不丢）。
- 多步用量累加；`turn/end` reason `error` → outcome `error`；recorder 失败隔离，不抛进父回合或子代理执行。

## 真机摸底（2026-12-08，platform pod `platform-5b447667cc-x5wbz`，ns `fd-prod`）

只读探针：`scripts/probe-subagent-metering-live.mjs`（pod 内 `node /app/scripts/probe-subagent-metering-live.mjs 3fdc7b8e8ac03b68`，better-sqlite3 经 `createRequire('/app/package.json')` 加载，readonly 打开）。

- 目标 cell `3fdc7b8e8ac03b68`（platform-test@findmail.com，非主账号）：`/data/cells/3fdc7b8e8ac03b68/data/data/app.db`，`has_subagent_table=true`（懒迁移已跑），`subagent_usage_events` **rows=0，backlinked=0**。
- 同库 `pack_usage_events` 实测列：`id, ts, user_email, session_id, agent_id, pack_id, outcome, duration_ms, room_id, conversation_id`——**无 token 列**；父行 token 对账走 provider usage 回调/账单侧，不读父行 token 列。现有 10 行父行 `agent_id=local`、`outcome=ok`。
- 全平台参照：cell `1da519d4c1c0bf89` 仅 1 行 cron 子会话（`parent_session_id=null, parent_turn_id=null, agent_id=local, attribution_source=none, total_tokens=152889`），**不带父反链，不能算 fan-out 证据**。

## 链路断点（如实记录，未造子行）

- 落表调用方全仓仅一处：`server/dsh-events.js:457` → `recordSubagentUsage()`（`server/usage-telemetry.js:86`），写当前 cell 的 `app.db`。`agent-runner/` 下**没有** `recordSubagentUsage` / `subagent_usage_events` 调用点；serving runner 的回合经 `agent-runner/manager.js` 本地 `#meterLine` + fleet 事件上报，不写 cell `app.db`，也不调子会话落表。
- 要在 `3fdc…` 库落出 3 行带反链的子行，必须由该 cell 归属的已认证 web/bot 会话走 cell dsh-events 路径，在一个父回合里真派发 3 个子代理；本轮环境没有 `platform-test@findmail.com` 的会话凭据/身份入口，合成 agent 走的是 runner A2A 路径，不在该落表链路上。
- 硬判据（达成才算对账成功）：3 行 child 的 `parent_session_id` + `parent_turn_id` **非 null**、`agent_id` 为真实 agent（非 local/none）、`outcome=ok`；父行与同 `turn_id` 的 usage_telemetry 侧对账 `Σ(子行 total_tokens) + 父行 token`。当前 0 行，判据不满足。

## 解除条件

- 取得 `3fdc7b8e8ac03b68` 归属会话的可用凭据（或由 MainAgent 侧 facet/internal-channel 派发入口），在 cell 路径真跑一次 3 子代理 fan-out；
- 复跑只读探针取三行子行 + 父行，按上面硬判据核对反链、agent_id、outcome 与 token 对账；
- 若 runner A2A 路径后续需要本子会话计量，需先在 `agent-runner` 侧补子会话事件 → 平台计量的上报挂钩（当前代码不存在该链路），再补真机证据。
