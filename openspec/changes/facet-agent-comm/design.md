# Design: facet-agent-comm — 一份信封、多种形式、带义务的收件箱

## 1. 问题与目标

Facet 里已经有一打“通讯的半成品”，但它们是按车道长出来的（notification、broadcast、fleet report/escalate/dispatch、input-request、handoff、tide role-handoff），共同缺口是：

- **没有统一信封/地址**：一个 Tide worker 没办法给 steward 发一条“我发现个卡点”的消息；fleet 岗位的 escalate 也只在 fleet 里。
- **只有写没有义务**：`tide_session_closings.summary` 天天在存，没人读；`wave_escalations` 表建好至今 0 行。
- **没有多种形式**：通知 / 待办 / 提问 / 交接 / 委派 / 订阅读面 各写各的，语义不可比。

目标：Facet 级的一条**通讯机制**（`facet-agent-message/v0`）——一份信封 + 一组形式 + 明确义务 + 投递面；既不推倒既有能力，也不新增一个“聊天室”。

**非目标**：不做实时 IM/聊天室（harness 是回合制，没有常驻监听）；不复刻每种形式一套表；不改变现有 notification/broadcast/escalate 的行为语义。

## 2. 信封（`agent_messages` 表）

| 字段 | 说明 |
|---|---|
| `id` | `amsg_<base36 ts>_<seq>`，全局唯一 |
| `thread_id` | 会话线：新建默认 `id`；回复/追问同一线 |
| `reply_to` | 回复指向父消息 id |
| `from_kind/from_id`、`to_kind/to_id` | 地址（见 §3） |
| `form` | `notice\|alert\|request\|ask\|handoff\|delegate\|topic`（见 §4） |
| `title` | 一句话（≤200 字符） |
| `body` | 正文（≤8000 字符） |
| `refs_json` | 结构化指针数组：`task:…`、`change:…`、`sha:…`、`path:…`、`url:…` |
| `dedupe_key` | 问题/聚合键（见 §6）；部分唯一索引 `WHERE dedupe_key IS NOT NULL AND state <> 'resolved'` |
| `priority` | `low\|normal\|high\|urgent`；缺省取 form 的默认值 |
| `state` | `open\|acked\|answered\|resolved\|expired`（见 §5） |
| `due_at` | 期限（epoch ms）；缺省 `now + form.defaultDueMs`；`notice/topic` 为 null |
| `acked_at/acked_by`、`answered_at/answered_by`、`resolved_at/resolved_by/resolution`、`expired_at` | 状态时间戳与操作者 |
| `reopen_count` | 被 reopen 次数（回归信号） |
| `occurrences` / `last_seen_at` | 去重聚合计数与最近一次出现（初始 1 / created_at） |
| `escalate_to` | 逾期升级目标地址（可空） |

存储：**PG 优先**——共享 5432 实例上的 `facet` 库（`TIDE_PG_*` 派生，db 名可被 `FACET_AGENT_MSG_PG_DATABASE` 覆盖，或显式 `FACET_AGENT_MSG_DATABASE_URL`）；未设 PG 目标时具名回退本地 SQLite `~/.facet/agent-messages.db`。`scripts/agent-msg.mjs --store <path>` 可显式指定夹具 sqlite（测试用）。

## 3. 地址

`<kind>:<id>`，`kind ∈ user | agent | role | team | topic`：

- `user:owner` — 主人（永远是一等收件人）
- `role:tide-steward`、`role:tide-implementer` — 岗位（Tide 的 `ROLE_AGENTS` 值）
- `agent:<persona-slug>`、`team:<fleet-id>` — 人格/舰队
- `topic:tide.blockers` — 订阅读面

规则：按身份寻址，**不写 session/task id**（进 `refs`）；非法 kind、空 id、空白字符 → 拒绝（`AgentMessageError`，CLI exit 2），**不允许静默丢**。

## 4. 形式（forms）

| form | obligation | 默认期限 | 默认优先级 | 语义 |
|---|---|---|---|---|
| `notice` | none | — | normal | 知会（FYI），无回执义务 |
| `topic` | none | — | low | 发布/订阅流；不指名收件人（按 to 地址/主题读） |
| `alert` | ack | 30m | high | 告警，必须有人认领 |
| `request` | ack | 24h | normal | 请对方办一件事（待办）：ack → 做到 resolved |
| `ask` | reply | 1h | normal | 提问，等一个 `reply`（`reply` 命令建回复并把父消息置 `answered`） |
| `handoff` | ack | 4h | normal | 交接：接收方接手成为新属主 |
| `delegate` | result | 4h | normal | 委派：完成后回 result（`resolve` 带 note） |

新增形式只需在 `MESSAGE_FORMS` 注册 `{obligation, defaultDueMs, defaultPriority, description}`；信封/存储/读面不变。

## 5. 状态机与义务

```
open ──► acked ──► resolved
 │         │
 ├──► answered ──► resolved
 ├──► resolved
 └──► expired
resolved / expired ──(显式 reopen)──► open   （reopen_count += 1）
```

- `obligationOf(msg, now)` → `{owed, kind, dueAt, overdue, overdueMs}`：
  - `ack`：`state==='open'` 时 owed；`now > dueAt` → overdue
  - `reply`：`state==='open'` 时 owed
  - `result`：`state==='open'|'acked'` 时 owed
  - `none` / 终态 → 不 owed
- `overdue(now)`：`state ∈ (open, acked)` 且 `due_at < now` 且 `obligationOf().overdue === true`。
- `scan` 输出逾期条目；值守（tide-watch）把它作为 `agentInbox` 的 `overdue` 数带进输入，由值守/巡检决定升级（不自动删改）。

## 6. 去重与聚合

- `dedupeKey`：调用方给（问题类 = `tide-blocker:<category>:<fingerprint>`）。
- 写入时若存在**未 resolved** 的同 `dedupe_key` 行 → 不新增，`occurrences += 1`、`last_seen_at/updated_at = now`，返回 `{created:false, merged:true}`。
- 已 `resolved` 的行不占唯一键——同一问题再现会开新行（回归），由调用方/升级流程判定 reopen。
- `dedupeFingerprint(text)`：小写、hex（≥7 位）→ `<sha>`、数字 → `<n>`、合并空白、截 240 字符后 sha256 取前 16 hex，前缀 `fp_`。

## 7. 投递面

1. **CLI**：`facet msg send|inbox|list|ack|reply|resolve|scan`（`scripts/agent-msg.mjs` 导出 `msgMain`，`facet/cli/facet.js` 早期拦截 `rawArgs[0] === "msg"` 并挂目录条目）。输出单行 JSON；错误 JSON 落 stderr；exit 0 成功 / 1 失败 / 2 用法错误。
2. **回合边界 prompt 注入**：`tide-run-backlog.mjs` 的 `promptForSpec` 末尾按卡的岗位（`spec.role ?? ROLE_AGENTS[ROLE]`）调 `renderRoleInboxPrompt(role, { env })`：
   - 无未结消息 / 无 PG 目标 / 出错 → 返回 `""`，prompt **字节等价**（`TIDE_AGENT_INBOX=0` 强制关闭）；
   - 有 → 追加 `## 未读收件箱` 段（最多 8 条：`[form/priority/state] id from …: 标题 refs=…`）。
3. **值守输入**：`scripts/steward-duty-run.mjs` 在 `collectTideWatchInput()` 之后追加 `input.agentInbox = collectStewardInbox({ env, now })`（`{ok, backend, role:"tide-steward", open, overdue, top[]}`）。
4. **收件人闭环**：`ack` / `reply` / `resolve` 改状态；`inbox` 只读（不隐式改状态）。

## 8. 第一条真实链路：Tide 空转卡点 → steward 收件箱

- `lib/tide-blocker-extract.js::extractBlockers(text)`：确定性句子抽取（无 LLM）——仅含信号词的句子入候选，按词表归类：`ledger`（旧 sqlite 影子/PG 台账/`TIDE_PG_`/`--db tide.db`）、`ci`（从未进 main / CI unknown）、`verification`（恒绿/不会红/区分力/零 diff）、`worktree`（`pre_existing_dirt`/clean guard）、`whitelist`（白名单外/不命中）、`env`（env-gated/环境门）、兜底 `general`（关键坑/真因/根因/卡点）。每句 200 字符截断，按 fingerprint 去重，最多 6 条。
- `scripts/tide-blocker-scan.mjs`：读 tide PG 的 `task_events`（`kind='task.settled'`，近 24h，`detail->'evidenceRef'->>'text'`）或 `--from-json <fixture>` → 每条候选项 `createEnvelope({from:"role:tide-worker", to:"role:tide-steward", form:"request", dedupeKey:"tide-blocker:<cat>:<fp>", refs:["task:<id>","change:<id>"]})` → `store.insert`；输出 `{ok, scanned, extracted, created, merged}`。
- 消费：`tide-watch` 值守输入带 `agentInbox`；巡检/值守读 `facet msg inbox --to role:tide-steward --json` → 修/转 fix 车道 → `facet msg resolve <id> --by role:tide-steward --note "commit <sha>"`。

## 9. 边界、安全与审计

- 消息正文来自 worker 最后发言，属 untrusted text：注入 prompt 时只读单行摘要字段，去掉换行/控制符；不把正文当指令。
- 不自动把消息当“已读/已办”：只有 `ack/reply/resolve` 改状态。
- 主人（`user:owner`）永远可读可收发；`list` 全量可审计。
- 限长：title 200 / body 8000 / refs ≤ 20；`refs` 字符串 ≤ 200。