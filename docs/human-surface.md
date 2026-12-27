# 人的信息面（Human Surface）

> 场景无关的「AI → 人」协作机制。回答一个问题：**AI 的产出怎么变成人接得住、做得了、处理完还能回写的信息？**

这套机制不绑定爬虫、数据 Pack 或任何单一领域。任何 AI（或岗位包/插件/CLI 脚本）都可以向人投递一条 `human-brief/1` 信封；投递经过统一入口校验，人侧有统一的列表 / 详情 / 处理回写 / 检索与注意力预算读数。

## 1. 为什么需要它

- AI 与 AI 之间有统一消息面，但 **AI 与人之间没有**：产出散落在话题、文档、聊天里，人不知道「现在要我做什么、要花几分钟、做完回到哪」。
- 只靠「投喂内容」会把人压垮：入口没有门禁（泛标题、无证据、超长、过重条目都落到人身上），处理结果也回不到 AI 手里。
- 因此需要一个**不依赖具体场景**的机制层：统一信封（`human-brief/1`）+ 入口校验 + 状态机（处理回写）+ 存储 + HTTP / CLI 读面。

```
投递方 (AI / 岗位 / 脚本)
   │  POST /api/human-briefs  或  facet surface submit --file brief.json
   ▼
入口校验（validateHumanBrief）── 不合格 → 4xx + 错误码，不落库、不落到人
   │ 合格
   ▼
human-brief-record/1（~/.facet/human-briefs/<briefId>.json，含 history）
   │
   ├─ GET  /api/human-briefs             列表 + counts + 注意力预算 + 过滤/检索
   ├─ GET  /api/human-briefs/:briefId    详情 + 处理历史
   └─ POST /api/human-briefs/:briefId/actions
              seen / read / decide / do / reply / snooze / dismiss / delegate / ask_back
```

## 2. 数据契约 `human-brief/1`

纯函数在 `lib/human-brief.js`。一条信封的字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `briefId` | 是 | `[A-Za-z0-9._-]`，≤64 字符 |
| `dedupeKey` | 是 | 同一事项的幂等/去重键（同 key 打开中重复投递 → `DUPLICATE_BRIEF`） |
| `version` | 否 | 默认 1；`supersedes` 出新版本时自动 +1 |
| `kind` | 是 | `decision` / `task` / `alert` / `change` / `answer` / `report` / `question` |
| `title` | 是 | 必须是一句结论/主张（≤120 字符），不能是「通知」「汇总」等泛标题 |
| `summary` | 是 | 1–3 条，每条 ≤280 字符 |
| `whyMe` | 是 | 为什么找你（≤240 字符） |
| `source` | 是 | `{type, id, url?}`：处理结果回写到哪；缺 → `WRITEBACK_TARGET_MISSING` |
| `evidence` | 是 | ≥1 条，每条带 `ref`/`url`/`text` 之一；缺 → `NO_EVIDENCE` |
| `asks` | 是 | `{what: decide\|do\|reply\|read\|none, options?, deadline?, allowOther?}`；`decide` 必须带 `options: [{id,label,consequence?}]` |
| `needsHuman` | 否 | 不填时由 `asks.what` 推导（`decide/do/reply` → true）；填了不一致 → `NEEDS_HUMAN_MISMATCH` |
| `priority` | 否 | `low` / `normal`（默认）/ `high`；`high` 必须写 `urgencyReason` |
| `estSeconds` | 是 | 正整数秒；超过单条上限（默认 300s）→ `ITEM_TOO_HEAVY` |
| `recipient` | 是 | `{owner, watchers?}`；缺 owner → `RECIPIENT_MISSING` |
| `producedBy` | 是 | `{agent, runId?}`：谁投的 |
| `producedAt` / `expiresAt` | 否 | ISO 时间；`expiresAt` 已过期 → `EXPIRED_ALREADY` |
| `thread` / `supersedes` | 否 | 线程与版本关系 |
| `state` | 否 | 默认 `delivered` |

### 2.1 入口校验错误码（`HUMAN_BRIEF_ERROR_CODES`）

`BRIEF_FIELD_MISSING`、`SUMMARY_TOO_LONG`、`NO_EVIDENCE`、`UNKNOWN_KIND`、`NEEDS_HUMAN_MISMATCH`、`DECISION_OPTIONS_MISSING`、`TITLE_NOT_A_CLAIM`、`ITEM_TOO_HEAVY`、`DUPLICATE_BRIEF`、`RECIPIENT_MISSING`、`URGENT_REQUIRES_REASON`、`EXPIRED_ALREADY`、`WRITEBACK_TARGET_MISSING`；处理阶段另有 `BRIEF_NOT_FOUND`、`BRIEF_ID_INVALID`、`BRIEF_RECORD_CORRUPT`、`BRIEF_SUPERSEDE_TARGET_MISSING`、`UNKNOWN_ACTION`、`BAD_STATE_TRANSITION`、`ACTION_FIELD_MISSING`、`OPTION_INVALID`。

HTTP 映射：校验类 / 动作字段类 → `400`；`DUPLICATE_BRIEF` / `BRIEF_SUPERSEDE_TARGET_MISSING` / `BAD_STATE_TRANSITION` → `409`；`BRIEF_NOT_FOUND` → `404`；`BRIEF_RECORD_CORRUPT` → `500`。

## 3. 状态机与处理回写

打开态：`delivered`、`seen`、`read`、`snoozed`；终态：`acted`、`replied`、`decided`、`dismissed`、`expired`、`retracted`、`superseded`。

| action | 需要字段 | 结果 |
| --- | --- | --- |
| `seen` | — | `delivered → seen` |
| `read` | — | `delivered/seen → read` |
| `decide` | `option`（在 `asks.options` 内，或 `allowOther` 下的 `other`） | `decided` + `resolution` |
| `do` | `note?` | `acted` + `resolution` |
| `reply` | `text` | `replied` + `resolution` |
| `snooze` | `until`（未来 ISO 时间） | `snoozed` + `snoozedUntil` |
| `dismiss` | `reason`：`irrelevant`/`too_deep`/`duplicate`/`later` | `dismissed` + `resolution` |
| `delegate` | `to` | 改 `recipient.owner`，状态不变，记 `delegations` |
| `ask_back` | `text` | 记 `askBacks`；`delivered/seen → read` |

终态后再动作 → `BAD_STATE_TRANSITION`（409）。每次动作追加 `record.history`（`{at, by, action, ...}`）。

## 4. 存储（`lib/human-brief-store.js`）

- 目录：`FACET_HUMAN_BRIEFS_DIR` 或 `~/.facet/human-briefs`；文件：`<briefId>.json`，0600 原子写。
- 记录 schema：`human-brief-record/1` — `{schema, brief, history, createdAt, updatedAt}`。
- 同 `dedupeKey` 且旧条仍打开 → `DUPLICATE_BRIEF`；显式 `supersedes` 才出新版本：旧条标 `superseded`，新条 `version = max(传入 version, 旧 version+1)`，`thread` 自动补 `{rootId, prevId}`。
- 系统状态动作：`markHumanBriefRecordState(id, state, …)`（`expired` / `retracted` / `superseded` 等）。

## 5. HTTP 面（`facet/human-brief-routes.js`）

匿名一律 `401`；响应 schema `human-brief-api/1`；`Cache-Control: no-store`；CORS 允许 `GET, POST, OPTIONS`。

- `GET /api/human-briefs?state=&kind=&owner=&needsHuman=&includeClosed=&q=`
  → `{ok, schema, count, counts:{total,open,needsHuman,expired,byState}, load:{openCount,openSeconds,openMinutes,budgetMinutes,overBudget}, briefs:[summary]}`
- `GET /api/human-briefs/:briefId` → `{ok, schema, briefId, brief, summary, history, createdAt, updatedAt}`
- `POST /api/human-briefs`（body = `human-brief/1`；缺省 `recipient.owner` / `producedBy.agent` 取当前登录者）
  → `201 {ok, schema, briefId, brief, summary, deduped:false}`；不合格 `400 {ok:false, error, message, errors}`；重复 `409`
- `POST /api/human-briefs/:briefId/actions`（body = `{action, option?, text?, until?, reason?, to?, note?}`）
  → `200 {ok, schema, briefId, brief, summary, history, updatedAt}`

路由已在 `facet/index.js` 注册；`lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` 由 `node scripts/rbac-host-wire-gen.mjs` 生成（`--check` 校验）。

## 6. CLI 面（`facet/cli/surface-commands.mjs`，顶层 `facet surface`）

```bash
facet surface validate --file brief.json          # 校验信封，列出全部错误码
facet surface submit   --file brief.json          # 投递（入口校验 + 去重 + 落库）
facet surface list     [--open] [--needs-human] [--state s] [--kind k] [--owner o] [--q kw]
facet surface show     --id briefId               # 详情 + 历史
facet surface act      --id briefId --action decide --option renew --text "按新账期续签"
facet surface act      --id briefId --action snooze --until 2026-12-28T01:00:00Z
facet surface act      --id briefId --action dismiss --reason too_deep
facet surface search   合同                        # 关键词检索（默认含已关闭，--open 只看打开）
facet surface ask                                 # 「我现在要处理什么」：按优先级/截止排序 + 预算
facet surface budget                              # 打开条目的注意力预算读数
```

输出单行 JSON；`exit code 0` 成功 / `1` 执行失败（错误 JSON 落 stderr）/ `2` 用法错误。

## 7. 测试与真实冒烟

- `node --test test/human-brief.test.mjs test/human-brief-routes.test.mjs test/human-brief-cli.test.mjs`（8 用例）：契约 18 个拒绝门、状态机、过滤/计数/预算、HTTP 401/400/404/409/201/200、CLI 全子命令。
- 本地真实 express + 真实 `registerHumanBriefRoutes` 冒烟：匿名 401、OPTIONS 204、POST 201、列表 counts/load、`seen → decide` 回写、详情 history、泛标题 400、终态再动作 409、检索命中。

## 8. 已知边界

- 纯函数 + JSON 本地存储，与 `execution-plan/1` 同规模；没接 web 页面与 PG（读面走 HTTP/CLI）。
- 过期不自动扫：`counts.expired` / `summary.expired` / `load` 按 `expiresAt` 计算，状态机不自动迁移；需要显式 `markHumanBriefRecordState(id, "expired")`。
- `needsHuman` 只由 `asks.what` 推导，不做个性化排序（按 `priority` + `deadline`/`expiresAt` + `producedAt` 排）。
- 没有自动的「认知契约 / 学习计划」求解器：那是上层产品（投递方）的职责，本层只提供统一信封、门禁、回写与检索。