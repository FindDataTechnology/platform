# 任务：tide-card-flow-pipeline

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。
> 本卡（backlog `bl-tide-card-flow-pipeline`）白名单只有本 change 目录，因此第 1 段全做，
> 第 2–4 段（接线到 `scripts/`）属于后续卡，**不勾**。

## 1. 规格与证据（本卡）

- [x] 1.1 四件套齐（proposal/design/tasks.md/tasks.yaml）+ ADDED delta
  **verify**: `npx openspec validate tide-card-flow-pipeline --strict`；四件齐由
  `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` 判。
  **本卡复跑（HEAD==基线 `7959fedb`）**：strict → `Change 'tide-card-flow-pipeline' is valid`
  （rc=0）；skeleton → `✓ tide-card-flow-pipeline`（rc=0）。重派轮交付已在工作树
  （未跟踪、待 gate 提交），本轮复跑判据并补此验证记录。
  **04:38 重派轮（`bl-tide-card-flow-pipeline--1.1`）复跑**：strict rc=0、skeleton rc=0，
  参考策略 `node --test .../prototype/flow-policy.test.mjs` → tests 19 / pass 19 / fail 0（rc=0）；
  HEAD 仍 == `7959fedb`，两判据由命令判绿，白名单文件无内容缺口。
  **05:10 重派轮（`bl-tide-card-flow-pipeline--1.1`）复跑**：strict → `Change
  'tide-card-flow-pipeline' is valid`（rc=0）；skeleton → `✓ tide-card-flow-pipeline`
  （rc=0）；prototype 单测 → tests 19 / pass 19 / fail 0（rc=0）；probe-ledger →
  四 flag 全红、rc=1（四态退出码符合）。HEAD==基线 `8d2db1c2f60d`，四件套与
  delta 保持完整。
  **05:37 重派轮（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797111287878-iudaq6`）复跑**：
  strict → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；skeleton → `✓ tide-card-flow-pipeline`
  （rc=0）；prototype 单测 → tests 21 / pass 21 / fail 0（rc=0，较 05:10 记录的 19 增 2，
  以当前文件实数为准）；probe-ledger → 三 flag 红（`capacity_idle_while_queued` running=5/10
  queued=90、`merge_head_wait` 最老 1343 分钟、`flow_mechanism_absent` 机制事件 0 条）、
  `batch_registration` 本轮绿（32/68 个多卡 change 60 秒内齐，47% 未过半数线；判据看 flag 不看
  绝对值，ledger 漂移属预期），verdict red、rc=1（四态退出码符合）。HEAD==基线 `182c1e99ae73`，
  四件套与 delta 保持完整，两判据由命令判绿。
  **05:48 重派轮（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797112073335-3sw3xz`，基线
  `5e069a26c`）复跑**：strict → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；skeleton →
  `✓ tide-card-flow-pipeline`（rc=0）；prototype 单测 → tests 21 / pass 21 / fail 0（rc=0）；
  probe-ledger → 三 flag 红（`capacity_idle_while_queued` running=4/10 queued=90、
  `merge_head_wait` 最老 1353 分钟、`flow_mechanism_absent` 机制事件 0 条）、
  `batch_registration` 本轮绿（32/68，判 flag 不判绝对值），verdict red、rc=1。
  HEAD==基线，四件套与 delta 完整。
**06:00 重派轮（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797112593634-hqsshb`，基线
`5e069a26c`）复跑**：strict → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
skeleton → `✓ tide-card-flow-pipeline`（rc=0）；prototype 单测 → tests 21 / pass 21 / fail 0（rc=0）；
probe-ledger → 三 flag 红（`capacity_idle_while_queued` running=4/10 queued=90、
`merge_head_wait` 最老 1353 分钟、`flow_mechanism_absent` 机制事件 0 条）、
`batch_registration` 本轮绿（32/68，判 flag 不判绝对值），verdict red、rc=1。
HEAD==基线，四件套与 delta 完整，两判据由命令判绿。
  **06:26 重派轮（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797112781106-995pol`，基线
  `5e069a26c`）复跑**：strict → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
  skeleton → `✓ tide-card-flow-pipeline`（rc=0）；prototype 单测 → tests 21 / pass 21 / fail 0（rc=0）；
  probe-ledger → 三 flag 红（`capacity_idle_while_queued` running=5/10 queued=110、
  `merge_head_wait` 最老 1365 分钟、`flow_mechanism_absent` 机制事件 0 条）、verdict red、rc=1。
  HEAD==基线，四件套与 delta 完整，两判据由命令判绿。
  **本轮复跑（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797112973955-rrfs9y`，基线
  `5e069a26c`）**：`npx openspec validate tide-card-flow-pipeline --strict` →
  `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
  `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` →
  `✓ tide-card-flow-pipeline`（rc=0）；
  `node --test openspec/changes/tide-card-flow-pipeline/prototype/flow-policy.test.mjs` →
  tests 21 / pass 21 / fail 0（rc=0）；
  `node openspec/changes/tide-card-flow-pipeline/prototype/probe-ledger.mjs` → 三 flag 红
  （`capacity_idle_while_queued` running=6/10 queued=114、`merge_head_wait` 最老 1369 分钟、
  `flow_mechanism_absent` 机制事件 0 条）、`batch_registration` 本轮绿（34/71，判 flag 不判
  绝对值），verdict red、rc=1（四态退出码符合）。四件套与 delta 完整，本轮未接线 `scripts/`。
  **06:07 重派轮（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797113153454-mxz1mq`，基线
  `5e069a26c3b52e790142fefb2cd5e0444dc119e5`）复跑**：`npx openspec validate
  tide-card-flow-pipeline --strict` → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
  `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` →
  `✓ tide-card-flow-pipeline`（rc=0）；旁证 `node --test
  openspec/changes/tide-card-flow-pipeline/prototype/flow-policy.test.mjs` → tests 21 /
  pass 21 / fail 0（rc=0）；`node openspec/changes/tide-card-flow-pipeline/prototype/probe-ledger.mjs`
  → 三 flag 红（`capacity_idle_while_queued` running=5/10 queued=114、
  `merge_head_wait` 最老 1372 分钟、`flow_mechanism_absent` 机制事件 0 条）、
  `batch_registration` 本轮绿（34/71，判 flag 不判绝对值），verdict red、rc=1（四态退出码符合）。
  HEAD==基线，四件套与 ADDED delta 完整，两判据由命令判绿。
  **本轮复跑（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797113338492-b1hzg2`，基线
  `5e069a26c3b52e790142fefb2cd5e0444dc119e5`）**：`npx openspec validate tide-card-flow-pipeline
  --strict` → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
  `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` →
  `✓ tide-card-flow-pipeline`（rc=0）。HEAD==基线，四件套（proposal/design/tasks.md/tasks.yaml）
  与 ADDED delta 完整；本卡为重复派发，交付已在基线内，本轮只复跑两条判据并补此记录，
  未接线 `scripts/`、未改白名单外文件。
  **本轮复跑（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797113781063-q2qnxx`，基线
  `39b81e7cb01f4f4e925e012c289eb19c5eefc3f9`）**：`npx openspec validate
  tide-card-flow-pipeline --strict` → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
  `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` →
  `✓ tide-card-flow-pipeline`（rc=0）。HEAD==基线，四件套（proposal/design/tasks.md/tasks.yaml）
  与 ADDED delta 完整；本卡为重复派发，交付已在基线内，本轮只复跑两条判据并补此记录，
  未接线 `scripts/`、未改白名单外文件。
  **本轮复跑（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797114697852-82xosp`，基线
  `593e1d1bcd8edcd2d44f741e6176a286da9a8b25`）**：`npx openspec validate
  tide-card-flow-pipeline --strict` → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
  `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` →
  `✓ tide-card-flow-pipeline`（rc=0）。HEAD==基线，四件套与 ADDED delta 完整；
  本卡为重复派发，交付已在基线内，本轮只复跑两条判据并补此记录，
  未接线 `scripts/`、未改白名单外文件。
  **本轮复跑（`bl-tide-card-flow-pipeline--1.1`，波次 `backlog-1797115496090-jijjuu`，基线
  `94e80b6759eb2cd273f44e47723113597db81859`）**：`npx openspec validate
  tide-card-flow-pipeline --strict` → `Change 'tide-card-flow-pipeline' is valid`（rc=0）；
  `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` →
  `✓ tide-card-flow-pipeline`（rc=0）。HEAD==基线，四件套（proposal/design/tasks.md/tasks.yaml）
  与 ADDED delta 完整；本卡为重复派发，交付已在基线内，本轮只复跑两条判据并补此记录，
  未接线 `scripts/`、未改白名单外文件。
- [x] 1.2 三病取证带可复跑命令与实测数（在途 136 / running 6 / queued 75 / 段配额 44-61-31 /
  36 个 change 60 秒内整批立账 / merge ready 最老 1153 分钟）
  **verify**: proposal.md「Why（三病，全部带实测）」四条 `sqlite3 ~/.facet/tide.db` 查询原样可复跑。
- [x] 1.3 absence 证明（平台无段级 WIP / 无常驻 worker / 无按件 needs）
  **verify**: 逐串 `-F` 循环（proposal.md「absence 证明」一节有原样命令与实跑输出），
  13 条缺席串各 `rc=1`、2 条正控件各 `rc=0`；**不用** `git grep -e 'a|b'`
  （BRE 下 `|` 是字面量，恒零命中，证明不了任何事）。

## 2. 参考策略（本卡，纯函数 + 单测）

- [x] 2.1 `prototype/flow-policy.mjs`：`validateSegmentPermits` / `entitlements` /
  `globalOnlyAdmit`（before）/ `admitBySegment` / `segmentCriterion` / `pairNeeds` /
  `planSegmentTurns` / `segmentWorkerAction`
  **verify**: `node --test openspec/changes/tide-card-flow-pipeline/prototype/flow-policy.test.mjs`
  → tests 19 / pass 19 / fail 0, rc=0.
- [x] 2.2 判据在真实数据上会红（负例）：实测快照上 `globalOnlyAdmit` 被
  `segmentCriterion` 判红（`segment_over_permit` + `review`/`merge` 各一条 `segment_starved`）
  **verify**: 同一条单测的第一个用例（它断言现状判据确实产出 `segment_starved`，
  不是把红侧写死在文档里）。
- [x] 2.3 台账探针 `prototype/probe-ledger.mjs`（只读；四 flag：`capacity_idle_while_queued` /
  `merge_head_wait` / `batch_registration` / `flow_mechanism_absent`；退出码 0/1/2 四态）
  **verify**: `node openspec/changes/tide-card-flow-pipeline/prototype/probe-ledger.mjs`
  → 现网四个 flag 全红、rc=1（数字随舰队漂移，判据看 flag）。**定时读者未建 → 不宣称闭环。**

## 3. 接线（后续卡，本卡不改 `scripts/`）

- [x] 3.1 `makeNeedsSatisfied` 增 `artifact` 读面（`via` 缺省按 `card`），接 `offerQueuedCards`
  **verify**: `node --test scripts/test-needs-artifact-pairing.mjs` → tests 9 / pass 9 / fail 0, rc=0；
  `scripts/tide-run-backlog.mjs` 内 `via=artifact` 命中（artifactEdgesOf + artifactVerdict + makeNeedsSatisfied + offerQueuedCards）。
- [x] 3.2 `tide drive` 段许可（`segmentPermits` 读配置、Σ>maxLive 启动 rc≠0、输出四段 `used/permits`）
  **verify**: `node --test scripts/test-segment-permits.mjs` → 24/24 pass（含 CLI 超配 rc=2 + 四段配额输出）；超配 `implement=5,review=4,verify=3,merge=2` (Σ=14>10) 打印 `SEGMENT_PERMITS_OVER_MAX_LIVE` + 两组数字。
- [x] 3.3 promotion sweep 换段抑制 + `tasks.segment_switch_deferred` 事件
  **verify**: `node --test scripts/test-segment-switch-deferral.mjs` → tests 10 / pass 10 / fail 0
  （rc=0）；`grep -n 'tasks.segment_switch_deferred' scripts/tide-run-backlog.mjs` 命中
  （`SEGMENT_SWITCH_DEFERRED` 常量定义 + offerQueuedCards 落事件接线，line 735 / 839）。
  纯函数 `segmentOfCard`/`changeOfCard`/`segmentSwitchOf`/`planSegmentSwitchDeferral` 落在
  `scripts/tide-run-backlog.mjs`，对拍真实台账形状（merge 卡 kind=review 按 --merge 后缀、
  needs 悬空、同段 rework 不计入）；`offerQueuedCards` 接线：被推迟卡不 offer、状态留
  queued、事件 detail 列全被推迟卡。3.1 的 `test-needs-artifact-pairing.mjs` 复跑 9/9 绿
  （offerQueuedCards 同函数无回归）。真 sweep 端到端（真台账上同一 sweep 单 change 跨段
  进入 ≤1）未跑——本卡只接线单测面，sweep 端到端属 4.1/4.2 收口。
- [ ] 3.4 段常驻 worker（`segment_worker.start|card|idle_exit`；`TIDE_SEGMENT_RESIDENT=0` 回落）
  **verify**: 连续 3 卡 → start 1 次 / card 3 次；空置 300s → idle_exit。

## 4. 收口（后续）

- [ ] 4.1 三处开关回落演练（permits=maxLive 单段、抑制关、worker 逐卡），回落即现行行为
  **verify**: 回落配置下今日快照的 admission 与原 `globalOnlyAdmit` 逐卡相等。
- [ ] 4.2 archive：strict 复跑 + 规格备份后 `openspec archive`
  **verify**: `npx openspec validate tide-card-flow-pipeline --strict` + 备份目录存在。
