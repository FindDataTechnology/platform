# tide-role-stages — spec delta

## ADDED Requirements

### Requirement: 判官 verdict 连续同值升级

同一 change 同一 task 的判官 verdict 在树未变更时连续出现相同非-pass 值达 N=2 次，SHALL 触发 escalate 事件而非继续派发判官或重跑实施。树在首次 block 后有提交时，SHALL 保持现有 rework 语义（新树得新 verdict），不升级。

#### Scenario: 连续两次同判词升级
- **WHEN** 同一 change 下同一 taskId 的 wave_reviews 尾部出现连续 2 条（或以上）相同的非-pass verdict（如 `block`），且自首条该 verdict 的 `at` 时间戳起，`openspec/changes/<change>/` 目录下**无任何 git 提交**（`git log -1 --format=%ct -- openspec/changes/<change>/` 返回空或时间戳 ≤ 首条 `at`），且当前回合有判官工作待决（judge 卡在池中且 `judgementPending === true`）
- **THEN** `planRound` 返回 `{ mode: "escalate", escalate: { taskId, verdict, streak, reason: "verdict-idempotent" } }`；驱动器写入**单条** `task.escalated` 事件（payload 含 `reason:"verdict-idempotent", taskId, verdict, streak`），打印人类可读行 `[escalate] change=<change> task=<taskId> verdict=<verdict> streak=<count> — tree unchanged since first block`；**不**派发任何 judge lane，**不**触发 implement 卡 rework/force-redo

#### Scenario: 树在首次 block 后有变更 → 不升级，走 rework
- **WHEN** 同一 change 下同一 taskId 的 wave_reviews 尾部出现连续 2 条相同的非-pass verdict，但自首条该 verdict 的 `at` 起，`openspec/changes/<change>/` 目录下**有至少一笔 git 提交**（提交时间戳 > 首条 `at`），且当前回合有判官工作待决
- **THEN** `planRound` **不**返回 `escalate` 模式；按现有逻辑进入 `verdictBlocked` / rework 模式（强制重跑 implement 卡或等待新 verdict）；**不**写入 `task.escalated` 事件

#### Scenario: verdict 交替出现 → streak 打断，不升级
- **WHEN** 同一 taskId 的 wave_reviews 尾部为 `block, pass, block` 或 `block, reject, block` 等非连续同 verdict 模式
- **THEN** `verdictStreak` 返回 `streak: 1`（仅计尾部最后一条）；`planRound` **不**触发 escalate（`count < 2`）

#### Scenario: 尾部 verdict 为 pass → streak 为 0，不升级
- **WHEN** 同一 taskId 的 wave_reviews 最新一行为 `verdict: "pass"`
- **THEN** `verdictStreak` 返回 `{ verdict: null, streak: 0, firstAt: null, lastAt: null }`；`planRound` **不**触发 escalate

### Requirement: escalate 事件幂等落账

同一 (change, taskId, streak) 的 escalate 事件 SHALL 仅写入一次；当 streak 计数增长时 SHALL 写入新事件并更新 streak 值；重复回合中 streak 未变 SHALL 不再追加事件。

#### Scenario: 同一 streak 计数不重复写入 escalated
- **WHEN** `planRound` 在连续回合中均满足 escalate 触发条件（`streak.count >= 2` 且 `!treeChangedSince` 且判官待决），且 ledger 中该 taskId **最近一条**事件已为 `task.escalated` 且其 payload `streak >= 当前 streak.count`
- **THEN** 驱动器**不再**追加新的 `task.escalated` 事件；本回合无副作用（除打印外）

#### Scenario: streak 增长时写入新 escalated
- **WHEN** 连续回合满足 escalate 条件，且 ledger 最近一条 `task.escalated` 的 payload `streak < 当前 streak.count`
- **THEN** 驱动器追加**单条**新的 `task.escalated` 事件，payload 更新 `streak` 为当前计数
