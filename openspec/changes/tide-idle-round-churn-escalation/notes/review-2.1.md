# Reviewer evidence — bl-tide-idle-round-churn-escalation--2.1

- verdict: **block**
- byRole: reviewer
- at: 2026-12-16T12:0x:00Z（round 1）
- acceptance: `npx openspec validate tide-idle-round-churn-escalation --strict` → rc=0（本条过，但 review 是四维全审，不只看 acceptance）

## 对拍结果

- 1.1 判据函数 `idleRoundChurnOf`（scripts/tide-run-backlog.mjs:283-312）：3 次 card 事件 <30s、无 gate pass → true；40s 间隔 → false；gate pass → false；不足 3 次 → false。与 tasks.yaml 1.1 判据逐条相符。`node --test scripts/test-idle-round-churn.mjs` 16/16 绿。
- 1.2 读面（lib/no-deliverable-escalation.js:113-120 `convergenceReasonsOf` 读 `task.idle_round_churn`；:51 ESCALATABLE_REASONS 含 idle_round_churn）：纯函数层面与 tasks.yaml 1.2 判据相符（base=claude → ladderExhausted 可判、base=doubao → escalation 指向 claude）。
- 约束四查：改动仅限 tasks.yaml 点名的三文件（tide-run-backlog.mjs / test-idle-round-churn.mjs / no-deliverable-escalation.js）+ change 目录 notes/tasks.md；无 MERGE_HEAD；main..HEAD 只有两张交付提交；工作树无功能面脏改动。

## Block 证据（复跑命令）

### must-fix 1：换人阶梯在生产路径不可达（proposal §What Changes 2 未交付）

- 位置：scripts/tide-run-backlog.mjs:5185-5192（churn 跳过）先于 :5254（resolveCardHarness / ladderExhausted→dispatch_exhausted）与 :4615（escalation 落事件）。
- 机理：`idleRoundChurnOf` 只看历史 card 事件时间戳（无「当前时间」上界）。卡被跳过 → 不再产生新 card 事件 → 旧的三条 <30s 事件永远成立 → 每次 run 都命中 churn 跳过，`continue` 在阶梯之前。
- 复跑：`node --input-type=module -e "import {idleRoundChurnOf} from './scripts/tide-run-backlog.mjs'; import {convergenceReasonsOf, shouldEscalateHarness, DEFAULT_ESCALATION_THRESHOLD} from './lib/no-deliverable-escalation.js'; const card=(at)=>({kind:'segment_worker.card',detail:{segment:'implement',worker:'implement#1',card:1,taskId:'t1',at}}); let events=[card(1000),card(11000),card(21000)]; for(let r=1;r<=5;r++){const churn=idleRoundChurnOf(events); if(churn) events.push({kind:'task.idle_round_churn',detail:{}}); console.log('run',r,'churn=',churn,'idleEvents=',events.filter(e=>e.kind==='task.idle_round_churn').length,'escalate(threshold='+DEFAULT_ESCALATION_THRESHOLD+')=',shouldEscalateHarness(convergenceReasonsOf(events),{threshold:DEFAULT_ESCALATION_THRESHOLD}));}"` → 输出 5/5 run churn=true，idleEvents 逐 run 累加，而 escalate 在 run 1 为 false（见 should-fix 2）。即便阈值下 escalate=true，该卡也到不了 :5254 —— 被 :5192 continue 截住。
- 后果：卡永久停在 offered，每 run 写一条 idle 事件，既不换人也不 blocked(dispatch_exhausted) 交人。proposal 承诺的「停得下 + 交得出」只剩停得下。
- 1.2 单测（scripts/test-idle-round-churn.mjs:87-135）直接注入事件到纯函数，不经过生产派发环 → 绿而不真。

### should-fix 2：阈值口径矛盾（一次 churn 不触发）

- lib/no-deliverable-escalation.js:45-47 注释「阈值 1 足够（一次 churn 就触发）」，但生产接线默认 `escalationThreshold = DEFAULT_ESCALATION_THRESHOLD`（=2，lib:36；scripts/tide-run-backlog.mjs:3168, :3194, :3212）。
- 复跑：`node --input-type=module -e "import {convergenceReasonsOf,shouldEscalateHarness} from './lib/no-deliverable-escalation.js'; console.log(shouldEscalateHarness(convergenceReasonsOf([{kind:'task.idle_round_churn',detail:{}}]),{threshold:1}), shouldEscalateHarness(convergenceReasonsOf([{kind:'task.idle_round_churn',detail:{}}]),{threshold:2}));"` → `true false`。单条 idle 事件在默认接线下不触发。

### should-fix 3：proposal 触发条件「无新文件」未实现

- proposal §What Changes 1 的触发条件含「无新文件」，实现（tide-run-backlog.mjs:283-312）只查 card 间隔 + gate pass，不查 convergence/产出。快速产出轮（<30s 间隔、gate 异步未过）会被误判 churn；叠加 must-fix 1 的永久性，误判不可逆。
