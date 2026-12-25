# 主理人团队契约（facet-steward-team）

> 对应 change：`openspec/changes/facet-steward-team/`（蓝图 `product-blueprints/facet-steward-team.yaml`）。
> 本页说明契约层模块的形状与纪律；本期模块为纯函数（design D2），不接数据库、不写台账、不接线真实运行时。

## 1. 三层交互统一入口与拍板纪律 — `lib/steward-team-contract.js`

蓝图故事 `us-steward-three-layer-interface` 的可判契约。模块是叶子模块：不 import 任何东西，只导出纯函数与冻结常量。

### 1.1 `classifyInbound(input)` — 三层路由分类

入参：`{ source?, kind }`

- `source`（可选，缺省时由 `kind` 反推层；`source` / `kind` 先 trim + 小写归一）：`team | peer-team | external-team | external` → 团队层；`owner | user | main-user` → 主用户层；`system | coordination` → 协调层。
- `kind`（必填，三层词表互不重合）：
  - `team`：`accept`（来件入园 / 接活）、`dispatch`（派活）、`result`（收结果）
  - `owner`：`clarify`（澄清）、`decide`（拍板）、`report`（汇报）、`escalate`（升级）
  - `coordination`：`reconcile`（对账）、`archive`（归档）、`exception`（异常升级）

返回：`{ ok: true, layer, action, route: { contract, entry }, trace: true }`；未知来源、未知动作、`source` 与 `kind` 跨层冲突、非对象入参一律 `{ ok: false, layer: null, action: null, error }`，**不猜层、不静默吞掉**。

路由表（复用既有契约名，不造第二套；所有层都要求留痕 `trace: true`）：

| layer | action | route.contract | route.entry |
|---|---|---|---|
| `team` | `accept` | `agent-team-serving` | `team-level-a2a`（团队级 a2a 端点；身份/授权/配额在入口判定，越权拒并留痕） |
| `team` | `dispatch` / `result` | `agent-fleet-orchestration` | `dispatch-lane`（派活送达 / 结果回流留痕） |
| `owner` | `clarify` / `report` | `owner-channel` | `conversation`（复用既有对话/通知） |
| `owner` | `decide` / `escalate` | `agent-fleet-decision-lane` | `owner-decision-queue`（既有拍板队列） |
| `coordination` | `reconcile` / `archive` / `exception` | `coordination-queue` | `conclusion-or-decision-queue`（产出结论或入拍板队列，不静默吞掉） |

### 1.2 `buildDecisionItem(input)` — 拍板项构造与校验

`options` 沿用既有 escalate 词表 `[{ value, label }]`（`server/fleet-decisions.js`）。**缺一拒绝**：

| 字段 | 规则 | 违反时 |
|---|---|---|
| `question` | 非空字符串，≤ 500 字 | `{ ok: false, error }` |
| `options` | 数组，**2–6** 项；每项 `value` / `label` 非空；`value` 唯一 | 拒绝（含选项数越界） |
| `evidence` | **必带**：非空字符串、`{ kind?, ref }`，或由二者组成的非空数组；空串 / 空数组 / 缺 `ref` 均拒绝 | 拒绝 |
| `severity` | 可选：`low | normal | high`（默认 `normal`） | 拒绝 |
| `recommendation` | 可选；若给出必须是某个 `option.value` | 拒绝 |
| `id` | 可选字符串，原样保留 | — |

返回 `{ ok: true, item }`，其中 `options` 归一为 `{ value, label }`，`evidence` 归一为 `{ kind, ref }` 列表。

### 1.3 `guardOwnerDecision(item, decision)` — 未拍板不代拍、不落地

`decision` 为主用户的拍板回复 `{ by: "owner", kind: "approve" | "reject", choice?, note? }`，未拍板时传 `null` / `undefined`。

| 场景 | `ok` | `decided` | `allowed` | `actions` |
|---|---|---|---|---|
| 未拍板（无 `decision`） | `true` | `false` | `false` | `[]`（零动作，`reason: "awaiting-owner-decision"`） |
| 拍板人不是 `owner`（如 `by: "steward"` / 缺 `by`）→ 代拍被拒 | `false` | `false` | `false` | `[]` |
| 主人 `reject` | `true` | `true` | `false` | `[]`（`outcome: "rejected"`） |
| 主人 `approve` 且 `choice` ∈ 选项值 | `true` | `true` | `true` | `[{ type: "apply-owner-decision", choice, label, note? }]` |
| 主人 `approve` 但 `choice` 不在选项里 / `kind` 非法 | `false` | `false` | `false` | `[]` |
| `item` 本身不满足拍板项契约（缺证据 / 选项数越界） | `false` | `false` | `false` | `[]` |

即：默认拒付；没有主人亲自拍板，永远零动作。

### 1.4 `admitInbound(input)` — 入口判身份 / 授权 / 配额，越权拒并留痕

`classifyInbound` 只回答「往哪走」，不回答「能不能进」。入口闸是 `admitInbound`，判定顺序与既有团队门（`server/team-serving-policy.js::decideServing`）同一纪律，错误码也沿用它的**闭集**（不造第二套方言）：

| 顺序 | 判定 | 拒绝码 | 说明 |
|---|---|---|---|
| 1 | 信封可分类 | `invalid_envelope` | 未分类成功不猜层，`detail.error` 带原错误 |
| 2 | 团队存在且未暂停 | `not_found`（archived）/ `team_paused` | 两个事实两个码 |
| 3 | 调用方身份可解析 | `unauthorized` | 无 `caller.subject` 一律拒；陌生人先证身份 |
| 4 | 授权 | `not_listed`（open 面不在白名单）/ `needs_approval`（listed 面无有效审批） | **空白名单 = 没人能进，不等于人人可进**；主人（`entry.owner`）不被自己的白名单卡 |
| 5 | 委托深度 | `depth_exceeded` | 先判深度再判配额，不让过深的链先花预算 |
| 6 | 配额 | `quota_exceeded` | `detail.field` 只点名耗尽的那一项（`calls` / `tokens` / `usd`，本身是公开数字），不泄漏内部 |

入参：`{ inbound, caller: { subject } \| null, entry, depth?, now? }`，其中 `entry` 携带 `state / owner / visibility / callers / approvals / quota / usage / maxDepth`，`now` 可注入时钟（审批过期按真实时刻判，不靠假设）。

返回：放行 `{ ok: true, admitted: true, code: null, route, audit }`；拒绝 `{ ok: false, admitted: false, code, detail, audit }`。**两条分支都带 `audit` 记录**（`kind: "steward-team-admission"`、`at`、`layer`、`action`、`caller`、`decision`、`code`、`trace: true`），宿主必须落这份记录——本模块仍不写台账（design D2）。这就是「越权被拒并留痕」的可判形态：留痕不是硬编码的 `trace: true` 声明，而是随拒绝一起返回、宿主必须持久化的那条记录。

```js
admitInbound({
  inbound: { source: "peer-team", kind: "accept" },
  caller: { subject: "team:morning-brief" },
  entry: { state: "active", owner: "owner@example.com", callers: ["team:morning-brief"] },
});
// → { ok: true, admitted: true, route: { contract: "agent-team-serving", entry: "team-level-a2a" },
//     audit: { kind: "steward-team-admission", decision: "admitted", code: null, trace: true, ... } }
```

### 1.5 示例

```js
import { classifyInbound, buildDecisionItem, guardOwnerDecision } from "./lib/steward-team-contract.js";

classifyInbound({ source: "peer-team", kind: "accept" });
// → { ok: true, layer: "team", action: "accept", route: { contract: "agent-team-serving", entry: "team-level-a2a" }, trace: true }

const built = buildDecisionItem({
  question: "是否把「晨报团队」加岗到内容部？",
  options: [{ value: "approve", label: "批准执行" }, { value: "hold", label: "暂缓" }],
  evidence: "turn:t_20261219_001",
});

guardOwnerDecision(built.item, undefined); // → allowed:false, actions: []（未拍板）
guardOwnerDecision(built.item, { by: "owner", kind: "approve", choice: "approve" });
// → allowed:true, actions:[{ type: "apply-owner-decision", choice: "approve", label: "批准执行" }]
```

## 2. 验证

```bash
node --test test/steward-team-contract.test.mjs
```

单文件测试，含真实负例：选项数 0/1/7、缺失/空白证据、非 owner 拍板（代拍）、无拍板零动作、越界 `choice`；入口闸的身份缺失、白名单外、审批缺失与过期、暂停/归档、深度越界、配额耗尽（含「深度先于配额」的顺序证明），每条拒绝都断言返回审计记录且只点公开字段。

门槛自身做过红绿对照：分别禁掉配额闸、把拒绝记录伪造成 `admitted`、把空白名单当成「人人可进」，三种变异各自跑红（2 / 4 / 2 条失败），恢复后 36/36 全绿。

## 3. 同变更其他模块（design D2，各自卡片落地）

| 模块 | 契约 |
|---|---|
| `lib/steward-team-discovery.js` | 发现并推荐系统已有团队 + 团队信息读面 |
| `lib/steward-work-plan.js` | 工作计划、缺失依赖逐条点名、偏离选项 |
| `lib/steward-advice.js` | 系统任务、带证据建议、改动只入拍板队列 |
| `lib/steward-twin.js` | 数字分身大脑：记忆召回、未采集标注、委托状三态 |

复用不重造：团队级 a2a 沿用 `agent-team-serving`；派活/收结果沿用 `agent-fleet-orchestration`；拍板队列沿用 `agent-fleet-decision-lane`；业务档案沿用 `server/steward-profile.js`；委托状沿用 `lib/personal-mandate.js`。
## 4. 值守工作流（定时任务承接）— `lib/steward-duty-workflow.js` + `scripts/steward-duty-run.mjs`

能力解析（上一节）回答「谁持有能力」，本工作流回答「一轮值守怎样独立跑完」：

```bash
node scripts/steward-duty-run.mjs --duty tide-watch --harness doubao --json
```

1. **只读采集**（`collectTideWatchInput`）：泵心跳 `~/.facet/dispatch/pump.heartbeat` 与 `tide-launch` / `tide-slot-worker` 进程、`df -k /`、loadavg、`vm.swapusage`、`facet work list --json`、`tide status --json`（台账 open waves）。任一探针失败在结果里落 `ok:false` / `flags`，不伪造健康读数。
2. **能力解析**（`planDutyRun`）：`tide-watch` → planner（planner 不可用降 strategist；均不可用 `NO_ELIGIBLE_ROLE` 如实失败）；`tide-diagnose` → strategist；升级方固定 `watch.escalate` → steward。可用 `--unavailable a,b` 声明缺位岗位。
3. **真实 ACP 回合**：`facet chat --harness <h> --pack packs/facet-steward-team/manifest.json --agent <resolved role> --prompt <duty prompt> --json`，物化该岗位 persona 与 `steward-duty` 技能。
4. **契约校验与落盘**：`parseDutyJsonFromText` + `validateDutyOutput` 要求 `status∈healthy|issue|unknown`、`summary` 非空、`evidence` 非空且每条含 `command`/`result`、`changes` 数组、`escalate` 为 `null` 或 `{to,reason,options?}`、`needsUserDecision` 布尔；报告写到 `~/.facet/data/steward-duty/reports/<stamp>-<duty>-<status>.json`（schema `steward-duty-report/1`）。

退出码（绝不把 unknown 当 pass）：`0`=healthy、`3`=issue（升级字段在输出里）、`4`=unknown、`1`=运行/契约失败（不是判词）、`2`=解析/配置失败（未知 duty、无合规岗位、manifest 不可读）。

现有定时任务职责的承接映射：

| 现有定时任务 | duty | 主值（按能力） | 升级 |
|---|---|---|---|
| Tide/Facet 定时巡检（每小时） | `tide-watch` | planner（缺位 strategist） | steward |
| FACET/Tide 重要迭代盯盘 | `tide-watch`；异常时 `tide-diagnose` | planner / strategist | steward（拍板项带 2–6 选项） |
| 异常处置与汇报 | `tide-diagnose` | strategist | steward |

真实轮验证（2026-12-24 00:35）：`--duty tide-watch --harness doubao` 解析到 planner，52.0s 返回契约 JSON `status=issue`（pump 心跳 78ms、18 个 slot worker、tide-run-backlog 存活均健康；但磁盘可用 2.48GiB、load15 14.65、swap 75%、openWaves 15 仅展开 6 条明细），escalate 给 steward 并给出 A–E 5 个选项、`needsUserDecision=true`，报告落盘。

接线边界：本节固化「工作流 CLI + 报告」；把 pack+role 做成 `facet work` harness 执行器的内建执行器（work card `input.duty` → `planDutyRun`）另立 change；`facet work` 定时器接线后即可替代外部 cron 触发。

## 5. 永忆 / 知库接线（值守的记忆）— `lib/steward-memory-bridge.js`

没有这一层时，每轮值守都是「失忆」的：报告只落本地 JSON，读不到上一轮结论，判词也不进永忆。本节说明怎么接、缺什么会怎样。

### 5.1 声明面（pack 维度）

`packs/facet-steward-team/manifest.json` 与 `docs/fleet-templates/facet-steward-team.seed.json` 顶层声明：

- `memory` 四轴（`store.home="member"`、`read.scope="own+shared"`、`read.budget=1200`、`write.authority="private"`）与 `process={distill:"on"}`；
- `mcpServers`：`fd-memory`（`memory_query` / `memory_recent` / `memory_read_page` / `memory_overview` / `memory_handoff_list` / `memory_write_page` / `memory_handoff_begin` / `memory_handoff_accept`）、`library`（`list_library` / `search_library` / `read_document` / `fetch_document_file`）与 `zhiyu-manager`（`zhiyu_rooms_read` 等知语协作面）；
- `toolkits`：`memory` → `fd-memory`、`library` → `library`、`zhiyu` → `zhiyu-manager`、`fleet` → `fleet`（`report_status` / `escalate` / `dispatch_post` / `decision_queue` / `decision_resolve` / `decision_escalate_to_owner`）、`steward` → `steward`（`steward_profile_read` / `steward_remember` / `steward_market_search`）；
- 岗位绑定：五岗都有 `memory/library/zhiyu`；主理人另挂 `fleet` + `steward`（派活/升级/拍板队列与业务档案），寻队官另挂 `steward`（市场寻队与业务画像读取），计划官/军师/书记不挂 `fleet`/`steward`（岗位分工在 `serving.card.skills` 的 watch.* 能力与 toolbox 最小权限里同时收口）。
- 其中 `memory` 是值守轮前 recall / 轮后 record 的读写面；`library`/`zhiyu` 供值守会话作知库检索与知语协作；`fleet`/`steward` 供主理人交互会话执行派活、升级、拍板与业务档案操作。

`read.budget` 就是轮前注入的上限：`formatMemoryContext` 按它截断并自报「已截断」。

### 5.2 岗位令牌（agent 维度隔离）

五个岗位各用自己的令牌，命名空间 `d/facet-steward-team/<agent>`——同一枚令牌会让五个岗位的写入混成一个身份。令牌文件 `~/.facet/steward-duty/role-tokens.json`（0600，`STEWARD_ROLE_TOKENS_PATH` 覆盖）：

```json
{
  "pack": "facet-steward-team",
  "roles": {
    "planner": { "project": "d/facet-steward-team/planner", "token": "…" }
  }
}
```

铸造（沿用平台的 deployment 令牌面，本 change 不自动铸真令牌）：

```bash
yongyi token mint --kind deployment --namespace d/facet-steward-team/planner
# 把返回的 token 写进上面那句 roles.planner.token，文件 0600
```

解析顺序（`resolveStewardRoleToken`）：`STEWARD_ROLE_TOKEN_<ROLE>` env → 共享令牌（**仅** `STEWARD_ALLOW_SHARED_TOKEN=1` 时，`source="shared-env"`）→ `role-tokens.json[role].token` → 都没有返回 `null`。共享租户令牌默认**不**顶替岗位身份：那是五个岗位互相串写的入口。

### 5.3 一轮里的两个时点

1. **轮前 recall**：`memory_query`（duty + role 关键词）+ `memory_recent`（`filter.metadata.kind="steward-duty"`，本岗自己的近几轮判词）两腿，知库经注入的 client 检索。结果压成 ≤ `read.budget` 的「已有记忆与知识（轮前检索）」段，插在只读硬约束之后、输出契约之前。
2. **轮后 record**：报告真的落盘之后，只对 `validated && status∈{healthy,issue}` 写一条永忆页（标题含 duty/stamp，正文带 `reportPath` / summary / changes / evidence，`metadata.kind="steward-duty"` 供下一轮 recent 腿找回）。`unknown` 永不写入——unknown 不是结论。

同一轮里令牌同时进 ACP 子进程 env（`YONGYI_TOKEN_<HARNESS>` + `FACET_MEMORY_TOKEN`），`facet/cli/acp-obligations.mjs` 据此挂上 `fd-memory`（http）与 `library`（stdio）两条义务 MCP 行——值守会话自己也能查记忆/知库，不必等桥喂。

### 5.4 降级语义（写在报告里，不猜）

报告 `steward-duty-report/1` 新增可选 `memory` 字段（不删旧字段，向后兼容）：

| 情形 | `memory` 关键字段 | 值守结果 |
|---|---|---|
| 正常 | `wired:true, role, project, recalled:{memories,knowledge,skipped}, written:true, page` | 不变 |
| `--no-memory` | `wired:false, reason:"disabled-by-flag"` | 不变（不 recall、不注入 env、不写） |
| 无令牌 / 令牌文件缺 | `wired:false, reason:"no-role-token"` | 不变（照常只读值守） |
| 永忆/知库不可达 | `wired:true, recalled.skipped:[{reason:"memory-unreachable"}]`，`written:false` + `skipped` | 不变（判词与退出码由原契约决定） |
| 判词 `unknown` / 契约失败 | `written:false`，`skipped:[{reason:"not-recordable"}]` | 不变（不归档） |
| `--no-write` / 落盘失败 | `written:false`，`skipped:[{reason:"report-not-persisted…"}]` | 不变 |

知库轮前检索没有注入 client 时记 `skipped:[{source:"fd-knowledge",reason:"no-knowledge-client"}]`（兼容旧桥字段名）——本轮的知识访问由会话里的 `library` 工具包承担，桥不假装查过。

### 5.5 升级闭环（escalate → 主理人收件箱）

校验通过且 `status=issue` 的 verdict 只要带 `escalate` 或 `needsUserDecision=true`，`runStewardDutyRound` 在轮后通过平台 `agent_messages`（`lib/steward-duty-escalation.js`）投一条 `form=alert` 给主理人收件箱：

- `from = agent:facet-steward-team/<本次 assignee>`，`to = agent:facet-steward-team/steward`；
- `refs` 带 `duty:<duty>` / `report:<报告路径>` / `task:<work task id>`（如有）；
- `dedupeKey = steward-duty:<duty>:<问题+选项指纹>`：同一问题未结案前重复出现只累加 `occurrences`，不刷屏；
- 结果写入报告 `escalationDelivery`（`queued` / `created` / `merged` / `id` / `skipped`），不改变 verdict 与退出码；`unknown`/契约失败/未落盘报告不投递；`STEWARD_ESCALATION=0` 或 `--no-escalation` 可关闭；无消息存储目标时 `skipped:"no-message-store"` 降级。

主理人收件箱读面：`GET /api/agent-messages?to=agent:facet-steward-team/steward`（或 `facet msg inbox --to agent:facet-steward-team/steward`）。

### 5.6 验证

```bash
node --test test/steward-team-memory-wiring.test.mjs test/steward-duty-workflow.test.mjs test/steward-duty-escalation.test.mjs
node scripts/test-facet-steward-team.mjs
```

桥面（请求形状、去重、有界、门、降级）全部注入 fetch / client，离线可跑；runner 的三条降级路径用假 `facet` 二进制跑完整一轮（`--no-memory` / 无令牌 / `--memory-url http://127.0.0.1:1/mcp` 必拒连），断言判词与退出码不变；升级投递用临时 sqlite `agent_messages` fixture 断言入箱、去重与报告字段。真 fd-memory / PG 收件箱的联通验证不在单测里做。

## 6. 定时值守卡（facet work 30 分钟 tide-watch）

值守的节奏住在 `facet work` 账本里，不靠 fleet cadence，也不新增逐岗 launchd cron：

- 30 分钟 `tide-watch` 卡模板：`packs/facet-steward-team/work-cards/tide-watch.card.json`（id `steward-tide-watch`，`requires.kinds=["harness"]`、`requires.capabilities=["steward-duty"]`，`input.duty="tide-watch"`，`deadline.seconds_max=420`）。
- `tide-diagnose` 手工/issue 触发卡模板：`packs/facet-steward-team/work-cards/tide-diagnose.card.json`（无 `cadence`，按需 `declare` + 手动 `run-now`/tick）。
- **cadence 真实形状**是 `{"every":{"number":30,"unit":"minute"},"anchor":"2026-12-26T00:00:00+08:00"}`（`packages/facet-kernel/src/work.js#parseCadence` 拒绝 `{"every":"30m"}` 字符串写法）；`anchor` 钉在 `+08:00` 整点，所以下一轮落在 Asia/Shanghai `:00/:30` 边界。
- 真实声明到共享 PG（schema `fleet`，workspace `tide`）：

```bash
export FACET_WORK_STORE_URL='postgres://chengsishi@127.0.0.1:5432/facet_work?schema=fleet'
export FACET_WORK_SPACE=tide
node facet/cli/facet.js work declare --space tide \
  --card packs/facet-steward-team/work-cards/tide-watch.card.json --json
```

- 执行驱动 `facet work up` 是平台的 work node（不是值守定时器本身）：本机 launchd `cloud.finddata.facet-work-steward` 保持
  `facet work up --space tide --node mac-steward-duty --capabilities steward-duty --cwd <runtime> --harness doubao --interval-ms 15000` 常驻；
  `FACET_WORK_STORE_URL`、`FACET_WORK_SPACE=tide`、`FACET_BIN` 与 `TIDE_PG_*` 由 `/Users/chengsishi/.facet/bin/facet-work-steward-launch.sh` 注入。
- 卡领取后走 `facet/cli/work-duty-executor.mjs` → 共享 `runStewardDutyRound`（轮前 recall、轮后永忆、升级闭环、30 分钟判词落盘）；单轮有超时护栏（`timeoutMs`，默认 240s 覆盖整个 ACP turn），超时会 `cancel` + `stop` 会话并把本轮写成 `invalid`（不把 `working` 卡无条件留给手工恢复）。租约过期时内核按 `worker_lost` 结算为 `predicate_failed` 并按 cadence 重排。

## 7. 主理人值守台（pack dashboard + monitoring + 只读聚合面）

- 只读聚合接口：`GET /api/steward-duty/overview?limit=12`（`facet/steward-duty-routes.js` + `lib/steward-duty-overview.js`），鉴权姿态与 `/api/goal/loops` 相同（本地 posture 匿名视图为 local owner，托管模式匿名 401），返回：
  - `counts` / `latest` / `recent`：`~/.facet/data/steward-duty/reports/*.json` 的最近判词、近 24h 轮次、健康/问题/未知计数；超过 2 小时没有新报告会显式标 `stale:true`，不把旧健康报告当实时健康；
  - `escalations.live`：主理人收件箱 `agent:facet-steward-team/steward` 未结升级（`open/acked/answered`）；`escalations.recent` 是各轮报告里的投递记录（收件箱不可达时仍可读）；
  - `workCard`：共享 `facet work` 账本里 `steward-tide-watch` 卡的真实 `state / nextAt / lastRunState / runs`（读不到时如实降级）。
- Pack 多看板：`packs/facet-steward-team/manifest.json` 的 `dashboards[]` 声明 `steward-duty-console`（`web/index.html`，标题「主理人值守台」）；源文件在 `packs/facet-steward-team/dashboard/web/index.html`，用 `node scripts/sync-steward-dashboard.mjs`（`--check` 检查漂移）把源文件字节级嵌进 manifest 的 `files`。看板打开后直接拉 `/api/steward-duty/overview`，30 秒自动刷新；接口不可用时保持诚实未知态。
- `manifest.monitoring` 写明值守异常判据（issue/unknown、报告超过 2 小时未更新、未结升级或重复增长、卡 paused/abandoned/nextAt 过期未领取、记忆闭环异常）与升级口径，默认 `severity_default:"high"`、`notify:"proposal-channel"`。
- 本地可见面同步：把更新后的 `packs/facet-steward-team/manifest.json` 放进本地 facet 的 `packs/facet-steward-team/` 并重启 `cloud.finddata.facet-broker`（boot 的 builtin fleet pack bootstrap 会重装 pack、物化 dashboard 资产）；本地预览入口 `/api/pack-dashboard/facet-steward-team/steward-duty-console/`。

验证命令：

```bash
node --test test/steward-duty-overview.test.mjs test/steward-duty-work-cards.test.mjs test/steward-duty-workflow.test.mjs
node scripts/sync-steward-dashboard.mjs --check
node scripts/test-facet-steward-team.mjs
```
