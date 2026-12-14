# Design

## Context

见 `proposal.md — Why`。本 change 承接父 change（`bind-fleet-turn-to-bench-verdict`，已归档）
摘出的两条未实现要求。父 change 的脊柱已就位并在生产通电，本 change 只补这两条语义，不动
已通电的回写通道。实现依赖的现状事实（本轮读码确认）：

```
paas（fleets.db SQLite）
────────────────────────────────────────────────────────────
lib/turn-claim-store.js       turn_claims —— 可变字段唯一合法居所
  turn_ref PK · closed_at · bench_run_id     （既有契约，注释钉死）
  「执行结果行只追加、按自增 id 增量导出 ⇒ UPDATE 永不重发」

server/routes/fleets-db.js    member_turn_events —— 只追加
                              decision_items.ruling_evidence TEXT —— 自由文本

server/fleet-runs.js          createFleetTurnLedger.end() —— 回合结算缝，唯一
                              保证会跑到的位置（cron / worker / delegation 三条
                              执行路径都经此）
lib/bench-turn-writeback.js   buildWritebackArgs 早已接受 artifactRefs 并透传，
                              但回合侧无生产者

lib/bench-ops-client.js       verdict 身份 = 结论标识 + 尺子 digest + 结局
```

关键约束：`turn_claims` 的「可变字段只住这里」与 `member_turn_events` 的「只追加」都是既有且
被注释钉住的决定，本设计不推翻任何一条。spec 原文「产出引用 MUST NOT 写入只追加的执行结果
表——派生导出按自增 id 增量，就地更新永不重发」直接决定了下列 D2。

## Goals / Non-Goals

**Goals**
- 拍板行以可解析形状承载判定引用；人能直接裁定、无评测结论的情形记明「无判定引用」。
- 回合产出引用有真实生产者，挂在 `turn_ref` 上，且可被执行链的下游消费。
- 存量部署零迁移成本：无 verdictRef / 无产出的路径，行为与改动前逐字节一致。

**Non-Goals**
- 不改判定回写通道（父 change 已通电）。
- 不重算 `runner_ref` 派生。
- §5 观测读面（按承载者 `verdict_state` 分布）—— 今日无 channel=verdict 判定可聚合，
  按任务自身指令「先等第一次真判定发出再建」，本 change 不做（持续挂账）。

## Decisions

### D1. 判定引用的形状：结构化 JSON，与纯文本共存

`decision_items.ruling_evidence` 从「只接受字符串」扩成可存 JSON。三态由 `kind` 判别：

- `{kind:"verdict", verdict_ref, ruler_digest, outcome, text}` —— 依据评测结论裁定。
- `{kind:"no-verdict-ref", verdict_ref:null, …, text}` —— 人直接裁定、无评测结论。
- 纯文本（存量 / 无 verdictRef 的 deputy 路径）—— 原文逐字节。

读面 `parseRulingEvidence` 输出 `{verdictRef, rulerDigest, outcome, text, kind}`，kind 判别
顺序刻意「先试 JSON、但要求带本模块 kind 标记」：一棵恰好长得像 JSON 的纯文本不被猜成结构化，
存量纯文本行因此读成 `{kind:"text", text:<原文>}`，NOT「无依据」。

**替代方案**：拆成三列（verdict_ref / ruler_digest / outcome）。否决——那样存量纯文本行
在三个新列上一片 null，读面必须猜「这行原本是文本还是无依据」；单列 + kind 把判别写在数据里。

### D2. 产出引用落 `turn_claims.artifact_refs`，不落 `member_turn_events`

spec 明令「产出引用 MUST NOT 写入只追加的执行结果表」。`export_platform.mjs` 按
`member_turn_events` 自增 id 增量导出、投影器把整行重发判为历史被改写，所以「回合结束后才知道、
还可能被重放补齐」的字段只能住 `turn_claims`（其注释已把这条理由写死）。这取代了父 change
tasks 2.2 原本「给 `member_turn_events` 加列」的设想——那一条本身就与 spec 冲突。

`artifact_refs` nullable、PRAGMA 守卫 ALTER、不回填。`null`（没记过）与 `[]`（确认零产出）
都读作「本轮没有产出引用」，但都不是「取不到」（读面另判，见 D3）。

### D3. 产出引用读面区分三态

run 读面（`GET /:id/runs/:runId`）按 `turn_id` 从 claim 取 `artifact_refs`，发
`artifactRefs` + `artifactRefsState ∈ present | none | unknown`：
- `present` —— 非空数组。
- `none` —— claim 存在但无引用（null 未记 / [] 确认零）＝「本轮没有产出引用」。
- `unknown` —— 无 claim（取不到这一行）。
「无产出引用」与「取不到」MUST 可区分（spec §3.3），这条三态就是那个区分。

### D4. 生产者放在回合结算缝，而非工具处理器

与父 change D3 同理：产出引用的来源若取决于 agent 是否记得调工具，等于没接。结算缝是三条
执行路径共用、唯一保证会跑到的位置。它同时喂两个消费者——claim 行与 bench 回写的 `artifactRefs`
参数（后者此前一直是「透传但无生产者」）。两者都 fire-and-forget：读库慢 / 缺失 MUST NOT
拖累或翻转已落定的回合。

引用从哪来：本轮 `outcome.toolBlocks` 经 `producedFilePaths`（镜像面捕文件用的同一个规则）
确定性地产出候选，再并入资源库同会话同窗口的行——前者无竞态，后者补稳定库 id。为此串行采集器
补传 `toolBlocks`（worker 车道早已传，补后两条车道的 stub/hollow 判据读同一事实）。

### D5. 人拍板无判定：显式标记，不是 null 列

主人多数裁定没有评测结论。若留 `ruling_evidence = null`，读面无法区分「人裁定无判定」与
「这行是旧数据、从没记过依据」。故 owner 路径即使无 verdictRef 也写 `{kind:"no-verdict-ref"}`
结构化标记——「人直接裁定」本身就是要留痕的事实，MUST NOT 读成判定失败或空依据。

## Risks / Trade-offs

- **[改 ruling_evidence 约定会影响既有读面]** → `rulingEvidence` 原始列值原样保留（所有既有
  消费方——digest 切片、UI 打印——逐字节不变），结构化读面另起 `rulingEvidenceParsed` 字段。
  已核：全仓 `rulingEvidence` 消费点仅 digest / UI / 两个写入点，均已覆盖。
- **[产出引用读库与镜像面写库竞态]** → 以 `toolBlocks` 的确定性产出为主，资源库读为辅且
  bounded 到回合窗口；竞态最坏结果是少抓一条辅助引用，不影响主产出、不翻转回合。
- **[设计已并入 proposal]** → 本文件在设计阶段缺省，实现期补写；决策未变，只是把「已做的
  判断」留档，便于归档后回溯。

## Migration Plan

1. SQLite additive：`turn_claims.artifact_refs TEXT`（nullable，PRAGMA 守卫，存量 null）。
2. 上线结算缝生产者 + 读面三态；无 `artifactsForTurn` 注入的部署（测试 / 老 mount）整段跳过。
3. `ruling_evidence` 只改写入约定，不改列类型、不迁移；存量纯文本行读作 text。

**回滚**：删生产者注入即回旧行为；`artifact_refs` nullable，回滚无需 down-migration；
`ruling_evidence` 新写入的 JSON 对旧读面（只会当文本切片）是合法降级。
