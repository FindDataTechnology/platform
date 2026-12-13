# Tasks

## 1. 消费者清点与状态机评审（先于任何代码改动）

- [x] 1.1 全仓枚举断言 `status === "done"` / `"done"` 字面量的读者（看板、console、task 查询、`server/routes/flows.js`、既有测试），产出一张「改了 `done` 语义后需同步改判的点」清单，验证方式：清单里每一处都点名文件:行，且以 grep 命令可复现 —— 见 `notes/consumer-inventory.md`（本 worktree 27 处直接比较，逐条判定；grep 命令与计数在文首）
- [x] 1.2 评审 `lib/wave-ledger.js` 的 `TASK_TRANSITIONS` 与 `SETTLE_TARGET`：确认「回合结束回 ready」不需新状态，确认 gate 结算所需的状态边（`ready→done` / `ready→blocked`）已在封闭边集内，验证方式：若缺边则在本任务补边并加负例（非法转移仍抛 `TASK_ILLEGAL_TRANSITION`） —— 边集已含 `running→ready`（:638）与 `ready→done|blocked`（:639），无需补边；非法转移负例见 `lib/task-ledger.test.js:216-220`

## 2. `done` 只由 gate 产生

- [x] 2.1 拆分 settle 语义：worker 回合正常结束只关闭 claim 并回 `ready`（`reason:"ok"` 不再→`done`），验证方式：单测 `dispatchTask` 正常返回后任务 `status==="ready"` 且存在 active→closed claim，`done` 未写 —— `scripts/test-tide-gate-settle.mjs`（2.1）、`server/tide-dispatch.test.js:134,139`
- [x] 2.2 新增 `completeTask(taskId,{gate})`：仅当 `gate.verdict==="pass"` 且四项检查均 `pass` 才 `ready→done`；`fail→blocked`；`unknown` 留 `ready` 并写事件，验证方式：三条单测覆盖 pass/fail/unknown 三种 verdict，断言目标状态与 `task.gate_settled` 事件 —— `scripts/test-tide-gate-settle.mjs` 2.2 (b)(c)(d)
- [x] 2.3 `completeTask` 把四项检查摘要写进 `task_ledger.evidence_ref`、整包写进 `task_events`，验证方式：单测读回事件 payload，含每项 `{id,status,reason}` —— `scripts/test-tide-gate-settle.mjs` 2.2 (b) 断言 evidenceRef.checks 与 gate_settled.detail.checks
- [x] 2.4 在 `tide-gate.js` 的 `mergeTideTask`/`assertMergeAllowed` 与 `completeTask` 之间统一「done 必带 gate 证据」的不变量，验证方式：构造一个无 gate 证据的 `done` 路径被拒绝（负例） —— 单一定义 `gateEvidenceComplete`（`server/tide-gate.js:205`）+ `TIDE_GATE_CHECKS`（`server/tide-task-fields.js:44`），`completeTask` 对 pass 要求 `requiredChecks` 齐全（默认四项；跨仓配对声明 `cross-repo-pairing`，空集直接拒绝，`lib/wave-ledger.js:1408` `COMPLETE_TASK_EVIDENCE_INCOMPLETE`）；负例 `scripts/test-tide-gate-settle.mjs` 2.4 ×3 + `server/tide-dispatch.test.js` 跨仓配对两条

## 3. 验收探针接线

- [x] 3.1 实现 `buildAcceptanceProbe(task, evidence)`，调 `evaluateAcceptance` 并把 `outcome`/`failed`/`unknown` 映射为 gate acceptance 检查的 `[{id,status,evidence}]`，验证方式：`file-contains` 命中→pass、未命中→fail、文件不可读→unknown 三条单测 —— `server/tide-acceptance-probe.js`；`scripts/test-tide-acceptance-probe.mjs` 8/8
- [x] 3.2 evidence 采集器：从 worktree 取 `changedFiles`（diff 白名单集）、回合 `output`、真机 `exitCode`、`workspace` 路径，验证方式：单测喂真实临时文件，`file-contains` 与 `exit-code` 判据分别打到真实文件/真实退出码（负例：文件不存在判 unknown 不判 pass） —— 采集器单源化到 `server/tide-gate.js`：`collectGateEvidence` / `changedFilesFromDeliverable` / `exitCodeOf`（原 dispatch、acceptance probe、chain probe 三处副本收敛为一处；真 git 读仍是 `probeDeliverable`）。`scripts/test-tide-acceptance-probe.mjs` 3.2 六条喂**真实临时 git 仓库**（base commit + 已跟踪修改 + untracked + 白名单外文件）与**真实子进程退出码**（`spawnSync` 跑 `process.exit(1|0)`）：changedFiles 收 base diff + untracked 且不被白名单过滤；`file-contains` 命中 pass / 未命中 fail / 文件不存在 unknown；`exit-code` 真退出码 1 判 pass、0 判 fail、未采集判 unknown；worktree 不可读 → `changedFiles:null`（不是 `[]`）→ 白名单判 unknown；白名单外路径在 plain card 上真判 `block` 并点名 `lib/secret.js`。命令 `node --test scripts/test-tide-acceptance-probe.mjs` → 14/14 通过；变异自检（`anyFiles`→`files`、`null`→`0` 两处）4 条转红后已还原。残留：真 ACP 回合产出的 exitCode 端到端仍归 7.2 真机轮
- [x] 3.3 `llm-judged` 无 judge 时保持 `unknown`（fail-closed），验证方式：不注入 judge 的单测断言该判据 `unknown` 且任务不得据此完成 —— `scripts/test-tide-acceptance-probe.mjs:53`（断言 `unknown` + `no judge supplied`）

## 4. 自转开机与心跳-租约不变量

- [x] 4.1 纯函数 `assertLeaseInvariant({leaseMs,heartbeatMs})`：`heartbeatMs>0` 且 `leaseMs≥2×heartbeatMs`，否则抛并点名，验证方式：正例通过、`heartbeatMs=0` 与 `leaseMs<2×hb` 两负例被拒 —— `server/tide-lease-invariant.js`；`scripts/test-tide-lease-invariant.mjs` 4/4
- [x] 4.2 `startConductorLoop` 启动即调该不变量；loop 默认传 `HEARTBEAT_MS`（去掉 0），验证方式：单测以坏参数启动被拒、以好参数启动通过 —— `server/tide-conductor-loop.js:18,40-44`；`scripts/test-tide-lease-invariant.mjs:24-33`
- [x] 4.3 在 boot/自愈入口启动 loop（先用显式 `includeWave` 白名单跑一轮观察），验证方式：boot 后一轮 tick 对白名单 wave 产生 offer/dispatch 事件，非白名单 wave 不动 —— `server/tide-conductor-loop.js` `startConductorLoopFromEnv` + `server.js` boot 段（`TIDE_CONDUCTOR_LOOP=1` + 必填 `TIDE_CONDUCTOR_WAVES`）；单测 `server/tide-conductor-loop.test.js`「4.3 boot」三条（白名单 wave 产生 `task.claimed`、非白名单仍 offered、无白名单拒绝启动）
- [ ] 4.4 长任务不双派：真机跑一个时长 > `LEASE_MS` 的 ACP 回合，验证方式：该任务只有一次 attempt、无 `lease_expired` 重派事件 —— **BLOCKED(needs-environment)**：需真机长回合；解除条件 = 真机跑一个 > `LEASE_MS` 的 ACP 回合，查 `task_events` 只有一次 attempt、无 `lease.expired` 重派

## 5. 字段单源与提示级/强制级边界

- [x] 5.1 新建 `server/tide-task-fields.js` 导出 `TASK_FIELDS` 及卡片↔台账映射常量，验证方式：常量含 `fileWhitelist`/`acceptance`/`baseSha`/`waveId` 等 —— `server/tide-task-fields.js`；`scripts/test-tide-task-fields.mjs` 5.1 两条
- [x] 5.2 `tide-task-card`、`wave-ledger` 的 row→task 映射、`tide-gate` 读取、`buildTidePrompt` 改引该常量，验证方式：全仓 `grep` 确认这些字段名不再各处手写；单测一处拼写错误能暴露 —— 四层均 import `TASK_FIELDS`/`CARD_TO_LEDGER`；拼写漂移负例 `scripts/test-tide-task-fields.mjs`「negative: a spelling drift…」通过（该文件另有一条与 5.2 无关的旧断言 stale-red，见 7.2 备注）
- [x] 5.3 `buildTidePrompt` 交付纪律段标注 `[advisory]`；`tide-gate.js` 顶部补指向 advisory 面的注释，验证方式：读两处代码可辨强制/提示边界 —— `server/tide-task-card.js:373-382`（`[advisory]` + 注释）、`server/tide-gate.js:9-17`（ENFORCED vs [advisory] 双向边界）

## 6. gate 作为链探针

- [x] 6.1 写探针脚本：读当前 open 波次在途任务，对每个跑 `runTideGate`（喂真 probes），输出 verdict 分布，四态退出码 0/1/2/3，验证方式：本地构造三种 verdict 各跑一次，退出码分别 0/1/2，探针 error 得 3 —— `scripts/probe-tide-gate.mjs`（真 git 证据 + 真 evaluateAcceptance + CI verdict 文件 + 真 openspec CLI）；`scripts/test-probe-tide-gate.mjs` 8/8：真全绿→0、真越界→1、未判→2、缺 db→3
- [ ] 6.2 在 `fd-infra-deploy/tools/chain-probes.json` 登记 `tide-gate` 探针（周期、四态、证据来源），验证方式：`chain-probes-gate` 机检通过该条 —— **BLOCKED(needs-environment)**：登记表在独立仓 `fd-infra-deploy`（本 worktree 无该目录），且条目要求 `reader` 指向集群 CronJob；解除条件 = 在 `fd-infra-deploy` 加 `line: tide` 条目并跑 `check_chain_probes.py`
- [x] 6.3 负例自证：在一个故意越界白名单的真任务上跑探针判 `fail`（退出码 1），验证方式：该负例跑出 fail 而非 pass（`criterion-must-fire-on-real-data`） —— `scripts/test-probe-tide-gate.mjs`「6.3 exit 1」：真 git worktree 里改 `lib/secret.js`（白名单只有 `lib/a.js`）→ 探针 exit 1 且点名该文件
- [ ] 6.4 部署为集群内 CronJob 并确认定时读者无人值守跑，验证方式：`kubectl` 见 CronJob 与最近一次成功 run 的 verdict 分布 —— **BLOCKED(needs-environment)**：需集群与生产命名空间；解除条件 = 部署 CronJob 后 `kubectl get cronjob` + 最近一次成功 run 的 verdict 分布

## 7. 收口

- [x] 7.1 `openspec validate wire-tide-gate-verdict-into-settle --strict` 通过 —— `openspec validate … --strict` → `Change 'wire-tide-gate-verdict-into-settle' is valid`
- [ ] 7.2 全量受影响单测绿；真机 tide 派发一轮全绿（gate 结算、心跳、验收均走真路径） —— **BLOCKED(needs-environment)**：本机 8GB 不跑全量，真机派发需真 ACP/真 CI；解除条件 = CI 全量绿 + 真机 tide 派发一轮。另：两条 pre-existing stale 断言（非本 change 写出、不在本轮可写范围）仍红——`scripts/test-tide-task-fields.mjs:135` 与 `scripts/test-tide-gate-wire.mjs:239` 都仍按 `ce95a2e90` 之前的口径期望 `block`，而 change-bound 卡片的越界文件现判 `unknown`
- [ ] 7.3 对 core 流程做真身份 ego 测试（若涉及读面），验证方式：真登录态下读面能区分「跑完未验 / 完成 / 判不出 / 阻塞」四态 —— **BLOCKED(needs-environment)**：需真实登录态 + 部署读面；解除条件 = 真身份 ego 跑 FlowBoard/task 查询，四态可辨
