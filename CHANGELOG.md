# Changelog

#### Changed
- 宿主离线（心跳 stale）不再空转 + 未发卡轮次自动换机（`lib/goal-loop-work-adapter.js` + `lib/fleet-controller.js`）：上一轮只处理了逻辑停用（`goal_node_quarantines`），节点进程挂掉/机器掉线（`work_nodes` 心跳过期 `staleAfterMs=180000`）时没有闸门——`requires.node` 钉在离线机的卡永远 `pending`、轮次永远 `waiting_work`；池化轮转落到离线机照样 `start_round`+`declare_work`；池内全离线也照常起轮。新增：`loadNodeLiveness(workEngine, nowMs)`（`work_nodes` 取 `nodeId→"online"|"stale"`；引擎无 `nodes()` 或无节点行时返回 `null` 不拦，向下兼容）；`healthyNow = 池内既不隔离也不离线` 为空且有离线机 → `waiting_all_hosts_offline`（`deferred:true`、`nodes[{node,nodeStatus,quarantinedUntil,reason}]`、`retryAt`=最早在线停用机恢复时刻或 null）并 break 不启轮；`local_converging` 段 `roundHost` 离线且该轮尚无卡（`resolvedTask.task` 不存在）且非 `--force` 时 `planNodeFailover(…,"node_offline",…)` 成功 → 记轮事件 `node_failover`（`fromNode`/`node`/`nodeTried`/`failures[failureClass:node_offline]`）+ tick 事件 `node_failover` 并 continue（同一 pass 发到新机）；无健康机可换 → 记 `waiting_node_offline`（`nodeStatus:"stale"`、`deferred:true`）+ `waitedRounds` + continue；离线机不写 quarantine 行（`unplaceableNodes = 隔离 ∪ 离线` 只参与换机）；`planNodeFailover` 允许 `node_offline`；控制器 waiting 列表补 `waiting_node_offline`/`waiting_all_hosts_offline`。测试：`test/facet-goal-loop-drive-pg.test.mjs` 真实 PG 新增 2 例（池全离线 `waiting_all_hosts_offline` → 续心跳后 `node_failover node-o1→node-o2`+`declare_work` 且隔离表空；定点离线机只开轮不发卡 `waiting_node_offline` → 续心跳同轮 `declare_work` → `--force` 直接发卡），10 套串行 **109/109**。
- live 取证（bundle `a2effcf71cdc282d`，4739.7 KiB；三台 Windows win-admin 26560 / win-xinru2-acp 6356 / win-xinru3 3848，`TASK=Running SHA=a2effcf71cdc282d`；控制器重启 leader `Bruces-Mac-75.local-91218`）：03:59:22Z 停掉 win-xinru2-acp 的 `facetwork-xinru2` 并杀 `work up`，04:02:33Z 心跳过期（stale hbAgoMs 201799）后 04:02:37Z 声明三个 goal——`fleet-offline-all-v1`（池 `[win-xinru2-acp(离线), win-xinru3(停用)]`）cycle 17–31 每 tick 记 `waiting_all_hosts_offline`、`rounds:[]` 无卡；`fleet-offline-failover-v1`（池 `[win-xinru2-acp, win-admin]`）04:02:51.725Z 记 `node_failover`（`fromNode:win-xinru2-acp` → `win-admin`，`failureClass:node_offline`）同格发卡到 win-admin → 交付 `5edd47f` → 合并 `32c7cdf`，r1 `verified@win-admin`、goal `completed`，`goal quarantine --list` 仍只有 win-xinru3 一行；`fleet-offline-pin-v1`（`execution.node=win-xinru2-acp`）cycle 17–31 每 tick 记 `waiting_node_offline`、`r1 local_converging` 无 `workTaskId` 无卡；04:06:58Z `Start-ScheduledTask facetwork-xinru2`（`STATE=Running WORKPIDS=10372`）→ 04:07:24Z 三台全 online → cycle 32 自动同轮发卡 `goal-fleet-offline-pin-v1-r1-a1-c0` → 交付 `b513a0c` → 合并 `5fee6fe`（`verified@win-xinru2-acp`），`fleet-offline-all-v1` r1 也在 04:07:06Z 于 xinru2 起轮发卡（中途两次 ACP 瞬时错误 `harness_blocked infra_failed` + `-h1 local_attempt_failed agent_failed`，a2 `ci_green`）→ 交付 `79348ce` → 合并 `c6e7d09`（`verified@win-xinru2-acp`，`localAttempts:2`）；三 goal 全 `completed`，中央仓 `node --test` **219/219**。
- 主机停用期间不再空转（`lib/goal-loop-work-adapter.js` + `lib/fleet-controller.js`）：停用表（`goal_node_quarantines`）此前只影响「选哪台」，不影响「要不要现在发卡」——池内全停时 `goalRoundNode` 挑出最早恢复那台后照样 `start_round` + `declare_work`，卡被停用节点（在线、`work up` 活着）领走再起一次 ACP 空会话；定点到停用机的 goal 同样立刻发卡。新增两道闸门：`waiting_all_hosts_parked`（`!open` 且池内无健康机：记 `nodes[{node,quarantinedUntil,reason}]`/`nextNode`/`retryAt`/`retryAfterMs`、`deferred:true` 并 break，不启轮不发卡）与 `waiting_node_parked`（`local_converging` 段：`roundHost` 在停用表中且非 `--force` 时记 `roundId/node/quarantinedUntil/retryAt/quarantineReason` 并 continue，轮开着但不发卡）；`ignoreHarnessWait`（CLI `--force`）是唯一越过入口；`loadQuarantinedNodes` 改为 `loadQuarantineDetails` 同时在手到期时刻与原因；控制器 waiting 归类表补两个 action。测试：`test/facet-goal-loop-drive-pg.test.mjs` 真实 PG 新增 2 例（池全停延迟 → 11 分钟后恢复机起轮发卡；定点停用机只开轮不发卡 → 清停用后发卡 → `--force` 越过），并删掉该文件头部早先脚本编辑残留的 15 行孤儿块；10 套串行 **107/107**。
- live 取证（bundle `2e0f5fc56e12aab4`，4737.8 KiB；整包铺三台 Windows：win-admin 28488 / win-xinru2-acp 2280 / win-xinru3 6556，`TASK=Running SHA=2e0f5fc56e12aab4`；控制器重启 leader `Bruces-Mac-75.local-8582`）：场景 A——`goal quarantine --node win-admin --seconds 240` 后声明 `fleet-park-all-v1`（`nodes:["win-xinru3","win-admin"]`），控制器 cycle 8/9/10/13 连续四个 tick 全记 `waiting_all_hosts_parked`、`goal status rounds:[]`、`work list` 无该 goal 的卡；停用到期后首个真驱动 pass 在 `win-admin` 起 r1、发卡 `goal-fleet-park-all-v1-r1-a1-c0` → win-admin 交付 `52f1ee3` → 中央合并 `6493a88`，goal `completed`、中央 `node --test` **143/143**。场景 B——`fleet-park-pin-v1`（`execution.node=win-xinru3`，额度停用到 2027-01-06T15:43Z）每 tick 记 `waiting_node_parked`，`goal_rounds` `status=local_converging`/`execution.node=win-xinru3`/无 `workTaskId`，`work list` 无卡；取证后 `goal pause`（`operator_paused`）。
- 账本连接自愈：pg 连接关闭/失败后由 work store 自行重开并重放 `search_path` 与放置闸，只有「发送前已知关闭」的请求才直接重放；`store.connection()` 报重连次数。节点不再因一次断线永久停在 `PG_CONNECTION pg connection is closed` 且不再心跳。
- socket 级失败（ECONNRESET/EPIPE/…）归一为 `PG_CONNECTION`，不再以未处理 errno 逃逸。
- 节点登记可退役：`engine.retireNodes` + `facet work nodes --prune-stale | --retire <id> [--dry-run]`，拒删仍持未过期租约的节点；`deleteNode` 四个后端齐备，jsonl 回放支持 `node.remove`。
- 铺包改为整目录 dist（`scripts/windows-rollout-dist.ps1`）：只覆盖 `facet.js` 会留下旧 `pg-wire-worker.js`/`pg-sync-worker.js`，新调用码配旧 worker 导致「修了但线上还坏」。
- live：win-admin 杀后端后同进程一 tick 内恢复；登记表 13 → 5 行全 online。


- 额度停摆按「节点停用」+ 未到期的 harness 等待不再重发卡（`lib/goal-loop-work-adapter.js`）：`win-xinru3` 的账号额度耗尽到 `2027-01-06T15:43Z`，旧行为只把**这一轮**记 `harness_blocked`，于是（a）并行槽位仍按节点数算、其它 goal 照样往死机器上排；（b）控制器每次巡检都按 `harnessRetries` 推导下一张卡，每 ~60s 就在同一个空账号上重新起一次 ACP 会话（真机实测 h1→h8 连撞 8 次，`retryAfterMs` 写进事件却没人遵守）。现在落 `harness_blocked` 后，若 `failureClass=quota_exhausted` 且 `retryAfterMs >= QUOTA_NODE_PARK_MIN_MS`（10min），用 `store.quarantineNode` 把 `round.execution.node` 停用到 `now+retryAfterMs` 并记 `node_quarantined`（池化 goal 同一 pass 即换机；30s 级短冷却仍只挡这一轮）；`driveGoal` 在动 work 前先看 open round 的 `harnessBlocked`，`at+retryAfterMs` 未到就 `waiting_harness`（`deferred:true` + `retryAt`）并跳过，不再推导下一张卡/不再起会话，记录由下一次真跑的 `local_green`/`local_attempt_failed` 清掉。测试：drive PG 新增 1 例（长冷却 → 隔离行 + `node_quarantined` + 池化换机 + `clear` 复位；`T0+1s` 再 drive 不 `declare_work`、不开会话、只报 `deferred`；`T0+21min` 才重试；5ms 短冷却不写隔离行），6 套 **72/72**（串行；并发跑时同文件两个 spawn-CLI 用例会互抢 PG 状态假红）。
- live 取证（bundle `e4d8f6613b3a6ba5`，4680.4 KiB；控制器 leader `Bruces-Mac-75.local-43005`；三台 Windows 同版 win-admin 25056 / win-xinru2-acp 7076 / win-xinru3 7284）：探针 goal `fleet-quota-park-v1`（`execution.node=win-xinru3`）由控制器自动起 r1，ACP 拿到「免费额度已用完」→ `harness_blocked`（`retryAfterMs=570618774`≈6.6 天）且同一 pass 把 `win-xinru3` 写进隔离表 `quarantined_until=1799250180272`（= `2027-01-06T15:43:00.272Z`，正好额度重置时刻，`reason=quota_exhausted`）；铺新 bundle 重启控制器后连续 tick 全是 `waiting_harness`（无 `taskId`/无 `waiting_work`）、`…-h9` 不存在 → 不再重发卡，`goal quarantine --list` 仍报该机停用到重置时刻；探针 goal 取证完 `pause`（`operator_paused`），隔离行保留为生产状态。
- 修「外部 tick 模式下额度重排把轮次静默卡死」（`lib/goal-loop-work-adapter.js`）：控制器是外部 tick 驱动（轮次卡由节点 `work up` 领卡执行、控制器只轮询），而「取消内核重排卡 + 记 `harness_blocked`」的逻辑写在 `autoExecute`/`runNow` 分支里，外部模式永不执行 → 撞额度的轮次永远停在 `local_converging`、`goal status` 零事件零提示。实测 `fleet-xinru3-v3` resume 后 r2 连续 30 个 tick 都是 `waiting_work pending`，卡片 `nextAt` 为额度重置日 `2027-01-06T15:43Z`。改为把该结算移出 `runNow` 门，外部模式同样取消重排卡并落到既有 `harness_blocked`（`retryAfterMs = failureRetryAt - now`，5 天重置就真等 5 天而不是空转 30s）；上线后同一轮立即落 `harness_blocked`（`retryable:true`、`failureClass:quota_exhausted`、`retryAfterMs:571888544`、`harnessRetries:1`、`localAttempts` 仍 1、`nextTaskId=…-h1`）。
- live 取证（bundle `02d1b8468f81abeb`，控制器 leader `Bruces-Mac-75.local-90697`，三台 Windows 同版 `win-admin` 8140 / `win-xinru2-acp` 1716 / `win-xinru3` 8156）：7 个历史 paused goal 全部退役——`fleet-cli-smoke-1798552682`（0 候选）、`fleet-xinru2-v3`（钉 dsh 节点已 stale）、`fleet-chengsi-v5/v6/v7`（`win-chengsi` 不再上报）、`fleet-xinru3-v3`（额度撞墙后 pause→archive，2 轮证据保留）与 `fleet-archive-v7`（completed 后归档，`completedAt` 保留）；归档后 `goal list --space tide` 29 条全 completed、`--all` 36 条含 7 条 archived、`continue --all` 扫描 0；`goal resume` 对 archived 报 `GOAL_NOT_PAUSED`，重复归档返回 `alreadyArchived`;归档后管线仍能跑：`fleet-archive-v7` 自动跑完 r1 → `11b7fda`→合并 `f16569d`，中央 `node --test` **116/116**。
- goal 收尾归档（`lib/goal-loop-store.js` + `lib/goal-loop-controller.js` + `facet/cli/goal-commands.mjs`）：新增 `archived` 终态与 `facet goal archive --goal <id> [--note] [--reason]`，把退役 goal（钉的机器已拆、操作者放弃的 dead end、0 候选 smoke）从活跃账本里摘出去而不删证据——`archiveGoal` 拒绝归档 `active`（`GOAL_ARCHIVE_ACTIVE`，必须先 pause 以免静默丢弃仍占机器的轮次）、重复归档幂等、写 `decision{action:"archived", fromStatus, fromPauseReason, stats}` 并保留 rounds/events；status 约束带 `DROP/ADD CONSTRAINT` 迁移既有库；`listGoals`/`listGoalSummaries`/`goal list [--all]` 默认隐藏归档项。修前 `goal continue --all` 每次巡检都要重扫那批 12-29 的 paused 测试 goal，而退役唯一手段是级联删轮的 `deleteGoal`。测试：drive PG 新增 1 例（active 拒绝→pause→归档→视图仍可读 paused round 且 tick idle→二次幂等→resume 报 `GOAL_NOT_PAUSED`→默认 list 隐藏/`--all` 可见），6 套 **70/70**（drive-pg 25/25）。
- 同 scope 候选串行化（`lib/goal-loop.js` + `lib/goal-loop-controller.js` + `lib/goal-loop-work-adapter.js`）：新增 `candidateScopePaths` / `scopesOverlap` / `scopeConflictWith`，`decideNextAction` 不再把声明 scope 与在途轮重叠的候选放进并行槽（不冲突的照样填槽，全被挡则 `wait_round` + `reason: "scope_conflict"` + `scopeBlocked`）；`tickGoal` 透传 `scopeBlocked`，drive 的 `waiting_parallel_slots` 带 `reason/scopeBlocked`。修前同 scope 并行必撞 `MERGE_CONFLICT`，白吃一个 local attempt。测试：core 1 例 + drive PG 1 例，6 套 **69/69**（drive-pg 24/24）。
- live 取证（bundle `8ae07ddb1f80f611`，控制器 leader `Bruces-Mac-75.local-2044`，三台 Windows 同版 `win-admin` 26656 / `win-xinru2-acp` 7640 / `win-xinru3` 9240）：`fleet-scope-v6`（三台池 + `maxParallel:3`，`c-pal-a`/`c-pal-b` 都声明 `scope: ["src/pal.mjs","test/pal.test.mjs"]`）只开 r1（45s 时仍只有 1 轮），r1 `verified`（`2ed3314`→合并 `df1bae9`）同一秒 r2 才开，r2 `verified`（`58866ab`→合并 `2576c03`），两轮 `local_attempts=1` 零冲突，中央 `src/pal.mjs` 同时含 `isPalindrome` + `palindromeList`，`node --test` **106/106**。
- 节点隔离（`goal_node_quarantines`，`lib/goal-loop-store.js` + `lib/goal-loop-work-adapter.js` + `facet/cli/goal-commands.mjs`）：某台机器在 harness 层失败（`infra_failed` → `node_failover`）后被写进隔离表，默认 `600000`ms（`FACET_GOAL_NODE_QUARANTINE_MS`，0 关闭）内跨 goal 不再被调度——`goalRoundNode(config, round, quarantined)` 只在健康机里轮转（显式钉死与轮上已记录的 `execution.node` 优先，池里全被隔离才回退全池），并行槽位按健康机数封顶；隔离机上的轮次 `ci_green` 自动解除（`node_quarantine_cleared`）。新增 `facet goal quarantine --node <id> --seconds <n> [--reason] | --list | --node <id> --clear`（`--list`/`--clear` 补进 `BOOLEAN_FLAGS`，修文档写法直接 USAGE），`goal status` 新增 `nodeQuarantine` 字段。测试：round-task-id 隔离跳过 1 例 + drive PG 隔离与 CLI 2 例，6 套 **67/67**（drive-pg 23/23）。
- live 取证（bundle `04e961ca65672fac`，控制器 leader `Bruces-Mac-75.local-53522`，三台 Windows 同版 `win-admin` 25272 / `win-xinru2-acp` 11544 / `win-xinru3` 4504）：先 `goal quarantine --node win-admin --seconds 900`，`fleet-multinode-v4`（三台池 + `maxParallel:3`）首 pass 只开 2 轮（r1 `c-fact-fn`@win-xinru2-acp → `d86c901`→合并 `b6ba073`；r2 `c-hypot-fn`@win-xinru3 → `c5a4f98`→合并 `fedddbd`），槽位腾出后 r3 `c-isprime-fn` 仍落 `win-xinru2-acp`（`92c0350`→合并 `159251e`），三轮全 `verified`、全程未用 `win-admin`，`goal status.nodeQuarantine` 可见该行，中央 `node --test` **100/100**；隔离到期后 `--list` 为空，`fleet-multinode-v5` 首轮回到 `win-admin`（`1cd5f0c`→合并 `105403e`），中央 **103/103**。
- 同一个 goal 多轮并行（`execution.maxParallel`，`lib/goal-loop.js` + `lib/goal-loop-work-adapter.js` + `lib/goal-loop-store.js` + `lib/goal-loop-controller.js`）：契约新增 `maxParallel`（默认 1，1..8，`MAX_GOAL_PARALLEL=8`）；新增 `openRoundsOf` / `goalParallelLimit` / `goalParallelSlots`（按机器池封顶），`decideNextAction` 并行感知（满槽 `wait_round`、在途候选不重复开轮）；store 去掉 `idx_goal_rounds_one_open` 唯一索引改普通索引 `idx_goal_rounds_open`；`recordGoalEvent` 支持 `roundId`；`pauseGoal` / `resumeGoal` 遍历所有 open / paused 轮；adapter 用 `waitedRounds` 在一个 pass 里轮转推进所有在途轮。测试：core 18 例 + drive PG 21 例（含「一次 pass 开 r1/r2/r3 各绑一台机器」「暂停停掉每一轮、恢复退掉每一轮」），6 套 **64/64**。
- live 取证：bundle `b6d84fd84e664058` 铺控制器与三台 Windows；`fleet-multinode-v3`（三机 + `maxParallel:3`）一次 pass 开出 r1/r2/r3 并行三轮（win-admin / win-xinru2-acp / win-xinru3），r2 交付 `2353845`→合并 `dcd5175`、r3 交付 `aea2a84`→合并 `4e0ceba`，r1 在 win-admin 撞 `ACP session/new MCP server startup failed` 两次（`harness_blocked` 不吃 attempt）后 `-h2` 交付 `ba00cb9`→合并 `c1d9412`，三轮全 verified、goal completed，中央 `node --test` **89/89**。
- 坏机器上的轮次自动转移到池内健康机器（`node_failover`）：`lib/goal-loop-work-adapter.js` 新增 `planNodeFailover`（只对 `infra_failed` 生效，显式 `node` 钉死与池内无未试机器时不转移），`goalRoundNode` 改为轮上已记录 `node` 优先于轮号轮转；`lib/goal-loop.js` 新增 `node_failover` round 事件（换机器不改状态、不动 attempt，累计 `nodeTried` / `nodeFailures`）。测试：core「node_failover 只换机器」+ drive PG「坏机只被问一次、机器用尽不再乱转」。
- 在途轮活过轮次预算（`lib/goal-loop.js`）：`decideNextAction` 的 `budget_exhausted` 与 `no_progress` 分支在仍有 open 轮时改为 `wait_round`，不再把还在跑的轮次搁浅（`fleet-multinode-v3` 曾因此在 r2/r3 已 verified 时被暂停）。测试：core「在途轮活过轮次预算」。
- live 取证：bundle `2f27f25a79bdd473` 铺控制器与三台 Windows（`win-admin` 24760 / `win-xinru2-acp` 13556 / `win-xinru3` 12284）；被暂停的 `fleet-multinode-v3` `goal resume` 后在途 r1 于 win-admin 自行跑通（`-h2` `ci_green`），goal completed，中央 89/89。
- 轮次自己记住执行节点（`lib/goal-loop-work-adapter.js`）：`start_round` 后把 `goalRoundNode(config, round)` 写进 `round.execution.node`，并对 `execution.node` 为空的历史轮做补齐；`goal status`（`facet/cli/goal-commands.mjs`）新增 `rounds[]` 摘要（round/candidate/status/node/workTaskId/attempts/ciRetries/harnessRetries/pauseReason/lastEvent）。测试：drive PG 新增「round records the owning node (pin and pool)」，6 套 **58/58**。
- live 取证：bundle `e54ed3b1501f9e1b` 铺控制器与三台 Windows（`win-admin` 25460 / `win-xinru2-acp` 7152 / `win-xinru3` 6892）；`fleet-multinode-v2` 自动跑完 3 轮，`goal status` 直读 `r1 verified@win-admin`、`r2 verified@win-xinru2-acp`、`r3 verified@win-xinru3`，交付 `037e56c`/`7c1f0f4`/`936bf7b` → 合并 `0baf9cd`/`8dad81b`/`319ba8c`，中央 `node --test` **74/74**。
- 新增 `execution.nodes` 多机节点池（`lib/goal-loop.js` + `lib/goal-loop-work-adapter.js`）：`DEFAULT_GOAL_EXECUTION.nodes=[]`、`normalizeGoalExecution` 接受 `execution.nodes`（字符串数组）；新增 `goalRoundNode(config, round)`——显式 `node` 仍钉死所有轮，否则按 `nodes[(roundNumber-1) % nodes.length]` 逐轮旋转；`buildGoalRoundWorkCard` 的 `requires.node` 与 `drive` config echo 均改用它/带上 `nodes`。测试：`lib/goal-loop.test.mjs`（15 例，含 nodes 归一/非法值）+ `test/goal-loop-round-task-id.test.mjs`（12 例，含 `goalRoundNode` 轮转/钉死/空池），6 套 **57/57**。
- live 取证：控制器与三台 Windows 铺同版 bundle `8d95e4418fd3e35a`（`win-admin`/`win-xinru2-acp`/`win-xinru3` 均 `NEW_SHA=8d95e4418fd3e35a` online）；`fleet-multinode-v1`（`execution.nodes:["win-admin","win-xinru2-acp","win-xinru3"]`）自动 Goal Loop 约 3 分钟跑完 3 轮——r1 `c-abs-fn` 卡 `requires.node=win-admin` 交付 `66be988`→合并 `0d59560`，r2 `c-maxof-fn` 卡 `requires.node=win-xinru2-acp` 交付 `a7ba8e6`→合并 `1c192a7`，r3 `c-minof-fn` 卡 `requires.node=win-xinru3` 交付 `82a481d`→合并 `380a96b`，三轮 `local_green,ci_green` → `verified`，goal `completed`，中央 `node --test` **61/61**。
- 修 `goal continue` 对 paused / completed goal 的误导提示（`lib/goal-loop-work-adapter.js` + `facet/cli/goal-commands.mjs`）：`harnessWaitInfo` 无 open round 时按 goal 状态命名原因（`goal_paused` + `pauseReason` / `goal_completed` / `no_open_round`）；continue 提示改为 paused → 用 `facet goal resume`、completed → 用 `facet goal add-candidate`（此前一律报 `no_open_round` 并让用户去 `goal drive`，对 paused goal 是 no-op）。
- live：第三个被缺陷四误杀的 `fleet-xinru3-v5` resume 后 round 2 a1 真撞 `stopReason unknown` → `harness_blocked(transient)` → `-h1` 交付 `cab6985` → 合并 `70455b9`（中央 53/53），三台误伤 goal 全部恢复；bundle `79b85ba1b1b97101` 控制器 + 三台 Windows 同版铺开，铺后冒烟 `fleet-winadmin-v7` → `8c08b38`→合并 `163973d`，中央 56/56。
- 修 `goal resume` 之后立刻 `budget_exhausted`：resume 会把 paused 的 round 记为 `cancelled (resumed)`，而 `computeGoalStats.totalRounds` 把 cancelled 轮也算进 `maxRounds` 预算，`maxRounds:1` 的 goal 一 resume 下一拍就又被暂停（实测 `fleet-xinru3-v8`）。`computeGoalStats` 新增 `budgetedRounds`（非 cancelled），`roundsRemaining` 与 `decideNextAction` 的 `budget_exhausted` 判定改用它；新开轮 `roundNumber = max(roundNumber)+1`（`lib/goal-loop.js`）。
- 修 goal-loop 轮次卡与 work 内核额度重排的双重状态机（`lib/goal-loop-work-adapter.js`）：内核 `79592f5f00` 把一次性卡 `quota_exhausted` 改成 `pending + nextAt(+30s)` 重排（≤2 次），adapter 只看 `waiting_work` 就 break → round 不记 `harness_blocked`、`-hN` 不涨、到点内核又跑一遍。现在 `runNow` 后若见 `pending + lastRunState=predicate_failed + failureClass=quota_exhausted`，先 `workEngine.cancel` 取消重排卡（防节点 work tick 二次执行），再走既有 `harness_blocked`（同 session、不吃 attempt、`-hN`）。
- live：控制器换 bundle `007c7cf2b373ac71` 后，之前被误杀的两个 paused goal `fleet-xinru3-v8`/`fleet-xinru3-v7` `goal resume` → 控制器自动开 round 2 → 均 `local_green,ci_green` 并合并（`ba5a693→31cb1c8`、`830e18e→db1a6a2`），中央 `node --test` 50/50（见 `docs/verification/cross-machine-git-delivery.md` 第十轮）。
- 修 ACP 会话以 `stopReason 'unknown' is not a successful end` 中止时被记成逻辑失败（`lib/goal-loop-work-adapter.js`）：新增 `transientHarnessAbort`，这类 `agent_failed` 改按 infra 处理——走 `harness_blocked`（同 session、`localAttempts` 不变、`harnessRetries+1`、按 `harnessCooldownMs` 等），事件 `failureClass=infra_failed` 并带 `transient:true`，仍受 `harnessRetry.maxAttempts` 约束。修前这种「起来 13–25s 就掉线、一次工具都没调」的会话两次就把 goal 打成 `local_attempts_exhausted`。
- 修轮次卡「生下来就过期」（同文件）：round 卡原写 `cadence:{kind:"at", at: now+1s}`，而声明要走校验 + PG 写入（实测 1.6–1.7s），`createdAt` 已晚于 `at` → 内核按一次性卡过期结算 `not_executed/expired`（实测 `cadenceAt 21:31:18.078Z < createdAt 21:31:18.754Z`），adapter 又当逻辑失败吃掉 attempt。改为轮次卡**不带 cadence**（无 cadence 的一次性卡恰有一个窗口，声明即到期、永不会被判漏），卡形状断言改为 `card.cadence === null`。
- live：`fleet-xinru3-v8` 撞 `stopReason unknown` 后 round 记 `harness_blocked(retryable:true, transient:true, failureClass:infra_failed, nextTaskId=…-h1)`，不再消耗 attempt；三 goal 同轮并行 `fleet-winadmin-v6`(`src/inc.mjs`) / `fleet-xinru2acp-v6`(`src/dec.mjs`) / `fleet-xinru3-v9`(`src/flip.mjs`) 全部只有 `local_green,ci_green`（零失败零 expired），依次合并 `ae1df96`/`05f3dee`/`4e9ff2d`，中央 `node --test` 44/44。bundle 重建 `57f617ce932e1d26`，控制器 leader 重启、三台 Windows 同版铺开（win-admin 16192 / win-xinru2-acp 10312 / win-xinru3 7000），铺后冒烟 `fleet-xinru3-v10` 交付 `763551d` → 合并 `702d68a`，中央 46/46（见 `docs/verification/cross-machine-git-delivery.md` 第九轮）。
- 修 Goal Loop 轮次任务 id 被历史卡占用时「继承旧卡终态」（`lib/goal-loop-work-adapter.js`）：新增 `roundTaskAdoption` / `resolveGoalRoundWorkTaskId` / `ROUND_TASK_ID_MAX_SHIFTS=5`，round 卡被占时改落 `-x1…-x5`，全占则显式 `shift_exhausted`；`execution.workTaskId` 一旦绑定即钉住。同时新增 `toEpochMs()`：`goal_rounds.created_at` 是 PG **bigint 毫秒**串，`Date.parse` 得 `NaN` 让陈旧判定静默跳过（`v3` 实验失败的根因），改为统一吃 ISO/Date/number/纯数字毫秒串。另修 `quota_exhausted` 在 round 层被判 `retryable:false` 导致 `harness_blocked` 永不到期：`retryable = failureRetryable===true || failureClass==="quota_exhausted"`，`retryAfterMs` 优先 `failureRetryAt`、否则回落 `harnessCooldownMs`。新单测 `test/goal-loop-round-task-id.test.mjs`（10 例，含 bigint-ms 回归例），drive 套件的 quota 断言由「turn 内重试 7 次」改为 1（与内核「额度在 turn 内不重试」语义对齐）：34/34 pass。
- live 取证：废弃卡精确占住 `goal-fleet-xinru2acp-v4-r1-a1-c0`（`abandoned`）后，round 落 `-x1`（未继承旧卡）→ 消耗一个 attempt → a2 交付 `59a0f20` 合并 `e634e50`（`src/chunk.mjs` + 测试），goal `completed`，中央 `node --test` 27/27；对照组 `fleet-xinru2acp-v3` 在修前被旧卡吃掉一个 logical attempt。bundle 重建 `5dfe7634f68b1d08` 并重启控制器 leader，三台 Windows 节点同版铺开（win-admin 24288 / win-xinru2-acp 9768 / win-xinru3 10752），铺后冒烟 `fleet-xinru3-smoke-20261231` 交付 `d1e236d` → 合并 `a371fa6`，中央 `node --test` 30/30（见 `docs/verification/cross-machine-git-delivery.md` 第九轮）。
- Fleet 控制器同轮并发驱动三台节点：一次声明 `fleet-xinru3-v1` / `fleet-xinru2acp-v1` / `fleet-winadmin-v2` 三个 goal，三张卡 ledger `windowStart` 在 20:03:37.104Z / 20:03:39.501Z / 20:03:40.483Z（3.4s 内，working 窗口重叠），全 pass；交付 `99a0c06`/`019dc94`/`28a9e61` 依次合并 `cb14fb6`→`4d443c8`→`a32d83a`，三 goal `completed`，中央 `node --test` 21/21（见 `docs/verification/cross-machine-git-delivery.md` 第八轮）。
- 新 bundle `504bbd1a8fe94f88` 铺到三台 Windows 节点（原 `58ccb4b10da46927`）：scp 到 `C:/facet/cache` 校验 → 备份 `facet-prev-58ccb4b10da46927.js` → 停任务杀进程 → 覆盖 dist → 起任务；`NODE_PROC` win-admin 27584 / win-xinru2-acp 10032 / win-xinru3 5752，三台 online。铺后冒烟 goal `fleet-xinru3-v2` 先撞 12-29 遗留同名失败任务（`predicate_failed/worker_lost`，`work declare` 不覆盖旧 id）→ `harness_blocked(infra_failed)` → harnessRetry `-h1` 任务成功：`b629a19`→`19362f0`，local_green+ci_green，`origin/main=19362f0`，中央 `node --test` 22/22。记下：goalId 勿与历史 round 任务 id 冲突。
- 修 `integrateGitDelivery`（`lib/facet-work-git-delivery.js`）：合并前先把中央仓库基线对齐 origin——落后则 `merge --ff-only` 快进，本地领先不动，真分叉显式 `DELIVERY_BASE_DIVERGED`，脏工作区 `INTEGRATION_WORKTREE_DIRTY`，fetch 失败 `DELIVERY_BASE_FETCH_FAILED`；返回带 `baseRef/baseSha/baseFastForwardedFrom`。起因：线上控制器用的 `fleet-git/central` 停在 `ac9869b` 而 origin/main 已到 `772a2b2`，旧逻辑在旧基线上合并后 `push HEAD:main` 必被 non-fast-forward 拒。单测补两条，8/8 pass（`ebdd80fde9`）。
- 用 esbuild 重建 `facet/cli/dist/facet.js`（sha256 前 16 `a3f21c0127ad…`→`504bbd1a8fe94f88`），`launchctl kickstart -k` 重启 fleet 控制器（fleet-runner 新 pid、重新选主为 leader），并声明 goal `fleet-winadmin-v1`（`execution.node=win-admin`）让控制器自动驱动：两轮 r1 `goal-fleet-winadmin-v1-r1-a1-c0`（`635caa6`→`2d39e9e`）、r2 `…-r2-a1-c0`（`5179ceb`→`d94fb67`）都由 win-admin 交付、控制器自动快进 central `ac9869b→772a2b2` 后合并、`node --test` local_green+ci_green；goal `completed`（verifiedRounds 2），`origin/main=d94fb67`，18/18 pass（见 `docs/verification/cross-machine-git-delivery.md` 第七轮）。
- `win-admin` 换有额度账号（用户 ID `3753048586351163`→`560077828011808`）并重接 ACP 后交付打通：`win-admin-delivery-20261231b` 判 `committed`/pass（`ee31b9b`→合并 `ca1d1eb`，`files:["src/array.mjs","test/array.test.mjs"]`，11/11）；随后三机同轮并行交付（`win-admin-round2-20261231`、`xinru2-number-20261231`、`xinru3-object-20261231`，同基线 `ca1d1eb`、改互不相交文件）全部 `committed`/pass，依次合并 `220c7d6`→`8c064a3`→`772a2b2`，`origin/main=772a2b2`，`node --test` 16/16（见 `docs/verification/cross-machine-git-delivery.md` 第六轮）。
- `win-admin` 重接并打开 git 交付（先克隆 `C:/facet/ws/facet`，onboard `--git-delivery 1 --git-remote origin --git-base-ref main`，`STOP_NODE 22936→NODE_PROC=20856`，bash 启动器 `start-node.sh` L10 起逐行确认 `FACET_WORK_GIT_DELIVERY="1"`/`GIT_REMOTE="origin"`/`GIT_BASE_REF="main"`、`PROJECTS={"facet":"C:/facet/ws/facet"}`）。真卡 `win-admin-delivery-20261231` 与随后「继续」卡 `win-admin-delivery-continue-20261231` 都在 ~10s 即结算 `quota_exhausted`，账本 `output` 原文「近 7 天免费额度已用完，预计1月5日 04:53 恢复」，内核解析出的 `failureRetryAt=nextAt=2027-01-04T20:53:00Z` 与之吻合：这个账号是 7 天免费窗口见底，再发「继续」不顶用，需换有额度账号登录或等 2027-01-05 04:53（见 `docs/verification/cross-machine-git-delivery.md` 第五轮）。
- 额度打满的修复（`packages/facet-kernel/src/work.js`：`failureRetryAt` + `quota_rearm`/`quota_backoff`）随新 bundle 铺到三台 ACP 节点（`win-admin` / `win-xinru2-acp` / `win-xinru3`，`facet.js` sha256 前 12 位均为 `173A3D5D46AE`），三台心跳 ≤20s。
- 真卡复验（win-admin 账号正处额度冷却）：`win-admin-quota-rearm-1` 结算为 `state=pending`、`failureClass=quota_exhausted`、`failureRetryAt=nextAt=2027-01-04T20:53:00Z`（本地 2027-01-05 04:53）、`quotaRearms=1`——不再是 `predicate_failed` 永久判死。对照：xinru3 账号有额度，`win-xinru3-quota-rearm-2` 走通 ACP 判 `committed`。
- 铺包时发现两条环境事实（写进 `docs/verification/quota-recovery-window.md`）：卡片默认 `FACET_WORK_GIT_DELIVERY=1`，而 xinru3 的项目目录没有 git origin，任何未 `input.gitDelivery:false` 的卡会在起 ACP 之前就以 `GIT_FETCH_FAILED` 判 `agent_failed`；win-admin 的 npm 装法吃不下 `npm i <tgz>`（`Invalid Version:`），改为解包覆盖 dist。
- 补上循环卡 `quota_backoff` 的真卡证据：`win-admin-quota-backoff-1`（`cadence:{kind:"every",every:{number:1,unit:"hour"},anchor}`）在 win-admin 上命中额度后 `nextAt` 被推到恢复时刻 `2027-01-04T20:53:00Z`（不是 anchor+1h），`quotaRearms` 未消耗；PG `fleet.work_records` seq 2030 结算 `reason=quota_backoff`。
- 节点默认交付开关收紧：`bootstrap-facet-node.ps1` 新增 `-GitDelivery`（默认 `'0'`）/`-GitRemote`/`-GitBaseRef`，bash 与纯 cmd 两种启动器都**显式**写 `FACET_WORK_GIT_DELIVERY`，不让机器/用户级同名变量漏进节点进程；打开交付且目标目录没有该 remote 时提前告警。修好后重接 xinru3 / win-admin，再在 xinru3 下发不带 `gitDelivery:false` 的 `win-xinru3-gitdelivery-default-1` → `committed`。
- `scripts/onboard-acp-node.sh` 加固（细节见 `docs/verification/onboard-acp-node.md`）：改 `scp` 传 bootstrap 并核对远端字节数（base64 塞进 `-EncodedCommand` 会超长、sshd 静默失败）；`run-bootstrap.ps1` 写成字面量脚本绕开 PS 5.1 剥参数引号（`-Projects` JSON 被剥成非法）；三个候选路径自动探测 facet dist；停同机旧任务时**同时停本节点旧进程**（任务已 Running 时 `Start-ScheduledTask` 是空操作，只覆盖启动器不改环境=假绿）；注册后断言启动器文件含 `FACET_WORK_GIT_DELIVERY` 且 `BOOTSTRAP_EXIT=0`。
- 第一轮铺包（`173A3D5D46AE`）不含 `fdd67786b0`「环境失败单独记账」；按各机原装法换到新构建 `A3F21C0127AD`（`win-xinru3` pid 8272、`win-xinru2-acp` pid 3868、`win-admin` pid 22936，心跳 10–15s 均 online），真卡 `win-xinru3-dist-a3f21c-smoke-1` 判 `committed`/pass（见 `docs/verification/quota-recovery-window.md` 第二轮铺包）。
- 新增只读探针 `scripts/probe-facet-work-node-env-pinning.mjs`：验证两种启动器变体都钉住交付开关、默认关闭、且开关被继承打开时无 origin 的目录会在 harness 前 `GIT_FETCH_FAILED`（S1/S2/S3 全 pass）。
- `onboard-acp-node.sh` 的 `stop_legacy` 不再一律停「任务名带 facet」的旧任务：先判任务类型（action 或它调用的 `.cmd/.ps1` 里命中 `work up` 才算 work 节点），只停其它 work 节点，旧 cdp `fleet node up` 任务打印 `KEEP_TASK` 不碰。据此重接 `win-xinru2-acp`（`--root/--project-root C:/facet/root-acp --capabilities windows,doubao-acp,xinru2 --task-name facetwork-xinru2`）全绿：`KEEP_TASK FacetWorkNode`、`GITDELIVERY=True`、`NODE_PROC=6500`；复查旧 cdp 节点仍 online（`win-xinru2`，doubao-cdp），新卡 `win-xinru2-acp-reonboard-20261231` 判 `committed`/pass。
- 打开「节点改代码 → 中央合并」整条链并真机验收（`docs/verification/cross-machine-git-delivery.md`）：`onboard` 新增 `--git-delivery 0|1 --git-remote --git-base-ref` 并断言启动器里 `FACET_WORK_GIT_DELIVERY` 的值（`GITDELIVERY_VAL=`）；`win-xinru3` 以 `--git-delivery 1 --git-remote origin --git-base-ref main --project-root C:/facet/ws/facet` 重接全绿（pid 6404）。真卡 `xinru3-delivery-20261231` 判 `committed`：ACP 改了 `src/math.mjs` + `test/math.test.mjs`，节点提交 `1df8a6a` 并推 `refs/heads/facet-work/xinru3-delivery-20261231` 到共享 origin；Mac 调 `integrateGitDelivery` 合并出 `2c87579` 并推回 `origin/main`，`node --test` 5/5。
- 交付第二轮验证「推回 main 后下一轮从合并结果起步」：`xinru3-delivery-round2-20261231` → 交付 `df40dae`（父 = `2c87579`，`src/math.mjs` 同时有 multiply/add/subtract），修复后的 `integrateGitDelivery` 合并出 `4e52760`、`files:["src/math.mjs","test/math.test.mjs"]`，`origin/main` 推到 `4e52760`，`node --test` 6/6。
- 修 `lib/facet-work-git-delivery.js`：`integrateGitDelivery` 的 `files` 恒为 `[]`（`diff-tree` 对合并提交默认无输出）→ 改按第一父求差 `git diff --name-only <mergeSha>^1 <mergeSha>`，单测补 `assert.deepEqual(integrated.files, ["impl.txt"])`（6/6 pass）。
- 修 `scripts/bootstrap-facet-node.ps1`：`-GitDelivery 1` 时对没有 remote 的目录（如 xinru3 的 `-Root`）做 `git remote get-url` 探测，stderr 在 `ErrorActionPreference=Stop` 下把脚本打死（BOOTSTRAP_EXIT=1、停在 1/5、启动器没重写而任务照起 = 假绿）→ 探测段包进 `try/finally` 临时降级为 `Continue`。`onboard` 的断言文件改 `LC_ALL=C tr -d '\r'`（输出里混 GBK 字节，UTF-8 下 `tr` 会 Illegal byte sequence 误报）。
- 第二台交付节点 `win-xinru2-acp` 打开交付（onboard `--git-delivery 1 --git-remote origin --git-base-ref main --project-root C:/facet/ws/facet`，`NODE_PROC=15268`，`KEEP_TASK FacetWorkNode`）：真卡 `xinru2-delivery-20261231` → 交付 `28b7328`（父 `4e52760`，新增 `divide`）→ 中央合并 `c015472`、`files:["src/math.mjs","test/math.test.mjs"]`、`node --test` 8/8。
- 两机并行同仓验证：`xinru3-parallel-20261231`（`cfe8c4a`，新增 `src/format.mjs`+测试）与 `xinru2-parallel-20261231`（`6207850`，`src/string.mjs` 加 `repeat`+新测试）同时 `working`、同以 `c015472` 为基线，依次合并出 `b953729`、`e39c0c0`，最终 `origin/main=e39c0c0`，`node --test` 10/10。记录见 `docs/verification/cross-machine-git-delivery.md` 第三、四轮。

#### Added

- `scripts/onboard-acp-node.sh`：把「接一台 Windows 机器成 doubao-acp 执行节点」从一台一遍的手工流程收敛成一条命令，`check` 只预检不动机器、`onboard` 走预检→停同机旧节点→下发 bootstrap→注册→台账验收。验收不认「台账里有这个 nodeId」，必须 online、能力含 `doubao-acp`、且心跳在 90s 内是新的，避免残留心跳被当成成功。
- 该脚本绕过三个反复踩到的坑并写进注释：远端 PowerShell 用 `-EncodedCommand` 而不是 `powershell -`（后者从 stdin 流式读脚本，脚本里一调外部 exe 就会吞掉剩余脚本，表现为输出断在第一行外部命令）；Windows 侧输出是 CRLF，解析前必须剥 `\r`，否则 `ok` 匹配不上、空值被判成非空；重装过的机器 ssh config 里没有 IdentityFile，`BatchMode` 下会直接 Permission denied，用 `SSH_IDENTITY` 显式给私钥。
- 实测：`check xinru2-win` 全绿；`onboard xinru3-win` 两次 `BOOTSTRAP_EXIT=0`，台账验收输出 `win-xinru3 online，心跳 90s 前，能力含 doubao-acp`。`win-admin`（3s）、`win-xinru2-acp`（18s）、`win-xinru3`（70s）三台 ACP 节点心跳均为新鲜。

### Unreleased

#### Added

- bootstrap：补齐节点真正能跑卡的前置条件——自动探测 PortableGit 并把 `git` 预置进启动器 PATH；`-Root` 与各 project 目录缺失时自动创建；目录不是 git 工作树时就地 `init`+初始提交（`-NoGitInit` 可关）；git 探测段的原生命令 stderr 不再触发 NativeCommandError 中断脚本。此前这些缺失会让卡以 `NOT_GIT_REPOSITORY` 直接判失败。

# Changelog

All notable changes to the Agent Cluster Platform will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

verification-scaffold 收尾：9 条故事从 draft 批为 ready 并经 change 级 gate 回执判为 verified。

**gate 回执模型修复**：`env_gated` 单独成态（不再被记成 pass）、回执带机器身份、按 (change, machine) 并存、
支持 `--import` 跨机回填；真引擎故事据此回落 `ready + 设备尾巴未验`，不再冒充 verified。

tide 人读面（openspec:tide-human-surface）：把内部台账/状态机从人的视线里拿开，只在机器面保留。

### Added
- **bootstrap 容忍 `schtasks` 提示**：任务不存在/已停止时 schtasks 往 stderr 写中文提示，`$ErrorActionPreference='Stop'` 会把它当异常终止脚本（首次装机必踩），第 4 步临时降级为 `Continue` 并按 `$LASTEXITCODE` 判失败。
- **`scripts/bootstrap-facet-node.ps1` 不再强制依赖 Git Bash**：`-BashPath` 留空即自动探测，探测不到就生成纯 cmd 的 `start-node.cmd`（环境变量用 `set "K=V"` 注入，ACP 规格 JSON 原样传入），`node-run.cmd` 转而 `call` 它；有 bash 时行为不变。用于只有 PortableGit cmd 部分（无 bash.exe）的节点。
- **`scripts/verify-on-windows.sh`**：一条命令把 change 验收发到有能力机器（默认 windows-admin）跑、
  把带机器标识的回执 `--import` 回来，并按 `pass > env_gated > fail` 打印每个 change 的判词与机器来源；
  看板行有 25s 上限，台账读不到时照实说「台账暂不可读」而不是把回执的绿当成看板的绿。
- **gate 回执三态与机器身份**（`scripts/tide-gate-record.mjs`、`scripts/tide-blueprint.mjs`）：场景态由探针
  标记决定（`env_gated` 优先 → 其次 `pass <story>.<scenario>` 断言 → 最后退出码），回执判词 `pass / env_gated / fail`
  （fail 优先于 env_gated，env_gated 优先于 pass），CLI 只有 pass 退出 0；回执增 `machine{id,host,platform,arch,node}`，
  证据在任何状态下保留 `stdoutTail`；回执库键改为 `(changeId, machine)`（同机重跑覆盖、跨机并存），新增
  `--import <file>` 并入他机回执且拒绝无 `machine.id` 的行；台账新增 `gateVerdictFromReceipt`（`env_gated → env_gated_pending`）
  并把 `machine` 带上看板行。契约见 `docs/verification/contracts.md` D9。
- **`scripts/probe-gate-receipt-identity.mjs`**：三条场景（gated 单独成态 / 有断言才叫 pass / 跨机并存与回填），
  含反例（原缺陷、失败与混合、被拒导入），不依赖引擎。
- **蓝图 `verification-scaffold` v6**：新增故事 `us-vs-gate-receipt-identity`。
- **`scripts/bootstrap-facet-node.ps1`**：把一台 Windows 机器接成 facet work 常驻执行节点，
  覆盖前置校验（node / Git Bash / CLI 登录 / facet dist）→ `acp-spec.json`（强制正斜杠、禁 `env`
  键）→ `start-node.sh` + `node-run.cmd` → `conhost.exe --headless` 计划任务 → 账本 `work nodes`
  核对 `online`。脚本内固化三条已验证的失败边界：spec 禁 `env`、必须 conhost 保活、起进程前先杀
  同 id `work up`（删任务不杀进程，双进程抢同一份租约）。`-Projects` 缺省时告警「带
  `requires.project` 的卡会永久 pending」，`-Uninstall` 可停机。配套
  `docs/verification/cross-machine-evidence.md` 新增两节：`requires.project` 项目级过滤根因
  （engines-1/2/3 从「永久 pending」到全部 committed 的对照）、bootstrap 实跑记录
  （`win-admin-engines-6` committed 双 pass、`sim6.txt` 落盘）。
- **`scripts/check-tide-skill-sync.mjs`**：tide-guide pack 正本 ↔ harness 安装副本逐文件
  SHA-256 + frontmatter version 比对；漂移指名文件、给一行修复命令、exit 1。`--fix` 把整棵
  技能树（`SKILL.md` + `references/**`）物化到安装副本，是发版前可用的「重装」。
- **`scripts/tide.test.mjs` / `scripts/test-tide.mjs`**：`tide help` / 裸 `tide` / 未知子命令
  三用例真调 wrapper 取退出码与输出；渲染函数单测（重复 change、空波次、超 10 波次三个负例）；
  真台账集成（12 波次夹具跑 `status` / `list` / `show`）；skill 人面契约（行数、黑名单、版本一致）。
- tide-guide pack 1.4.0：四份技能正文压到人读骨架（dispatch/merge ≤60 行、status ≤45、ask ≤30），
  gate 四态表、flag 全表、会话解析等内部语义下沉各技能 `references/`。

### Changed
- **`tide status` / `tide list` 人读行以 change 名开头**，波次/任务 id 退到行尾括号：
  `facet-components  ready=1/1  [closed]  (backlog-1796902416147 · tide-backlog)`。
  默认只列最近 10 个波次，`--all` 全量，`--json` 不受限量影响。
- **`tide show` 人读不再吐裸 JSON**：先给摘要头（任务名 / 状态 / gate 人话 / 下一步 / runCwd），
  再给最近 10 条折叠事件；裸 JSON 与全事件只在 `--json`。
- **`tide status --json` 新增 `changes[]`**（`changeId` + `card.title` 归并，title 缺省回退 id），
  只加字段、不改类型、不删旧字段。
- gate 结论改从最后一条 `task.gate` 事件读（台账行常常没有 gate 列），已判 `unknown` 的任务
  不再显示成「未判」。

### Fixed
- **已安装 tide skill 与 pack 源静默漂移**：pack 1.3.0 / 安装副本 1.2.0、四份全差一字节，
  没有任何闸发现——现在由 `check-tide-skill-sync.mjs` 判红并可一行修复。
- `facet-tide` 开源包重切至 0.2.2（携带新人读渲染层）。

## [1.3.29] - 2026-11-28

桌面端发布链路的整轮修复，以及 Linux 客户端首次发布。

### Added
- **Linux 桌面客户端（AppImage x64）**：免 root、单文件、原子自更新。以 AppImage 形态运行时
  自动查新/差分下载/退出时替换自身；解包运行（无 FUSE 2）时如实降级为「仅提示」，不谎报已安装。
- **移动端 Android 分发**：签名 APK 发布到官网下载域 + 版本清单（`app-releases.json`），
  App 内「检查更新」读同一份清单，不需要任何应用商店账号。
- 官网下载页新增 Linux 与 Android 条目；iOS 如实说明需付费开发者账号。

### Changed
- **更新发布道迁移到公网 HTTPS**（`platform.finddatatech.cloud/dl/platform/lane/`）。此前默认通道是
  内网地址，从官网安装的用户查新必然失败——这是「装了升不了级」的根因。内网地址降为可选兜底
  （设置面可配，两条更新路径都会回退）。
- **签名事实随产物走**：`build-flags.json` + macOS `codesign` 校验，取代一个从未被设置的
  环境变量（它导致 macOS 即使签名也永远只提示不安装）。
- **更新目标按平台+架构选择**：Intel Mac 不再被引导下载 arm64 包；跨平台清单混入也不会
  把 AppImage 发给 mac 客户端。
- 差量升级：发布 blockmap 并在元数据里写 `blockMapSize`。

### Fixed
- **发布道正在广播预发布版本**（`1.3.29-test`，持续三周）——已清除，收敛到最后一个正式产物。
- **发布门**：预发布标记或版本不递增时发布硬失败，`release-sync` 拒写。
- **三向对账**（公网道 / 发布标记 / 内网兜底）：任一侧预发布即红、兜底落后即红；此前的
  两向对账在「两边同坏」时报 OK。
- 官网站点镜像构建因匿名 GitHub API 配额打满而中止（48/73 仓 403）——改为使用 job 自带的 token。

### Known limitations
- Linux 常驻管家（steward）明确不支持：AppImage 每次挂载到临时目录，注册自启单元必然失效。
- macOS / Windows 安装包仍未签名（无代码签名证书）。
- 移动端 iOS 无公开分发；OTA 未做。

## [1.0.0] - 2026-10-20

### Added
- **Core Features**
  - Pack cluster metadata support in manifest validation
  - Dynamic cluster creation API with 7 REST endpoints
  - SQLite database persistence layer for clusters
  - Cluster-aware scheduling tools (cron_create, cron_list)
  - Auto-termination of inactive clusters (24h idle / 7 day absolute)
  - Rate limiting: 10 cluster creations per hour per user
  
- **UI Components**
  - ClusterComposerModal component for creating dynamic clusters
  - Cluster info section in PackDetailDialog
  - Cluster listing in AgentsPage
  - ClusterCard component for displaying clusters
  
- **API Endpoints**
  - `POST /api/clusters/dynamic` - Create new cluster
  - `GET /api/clusters/:id` - Get cluster status
  - `PATCH /api/clusters/:id` - Update cluster metadata
  - `DELETE /api/clusters/:id` - Terminate cluster
  - `POST /api/clusters/:id/agents` - Add agents to cluster
  - `DELETE /api/clusters/:id/agents/:agentId` - Remove agent from cluster
  - `GET /api/clusters/user/:email` - List user's clusters
  
- **Internationalization**
  - English translations for all UI elements
  - Chinese (Simplified) translations for all UI elements
  
- **Testing**
  - Comprehensive unit test suite (8 tests)
  - OpenSpec validation integration
  - Test scripts for cluster platform
  
- **Documentation**
  - Full implementation guide
  - Quick start guide with examples
  - Deployment guide with troubleshooting
  - Status reports and summaries
  - README files

### Changed
- Extended pack manifest schema to support cluster metadata
- Updated catalog.js to include cluster fields in responses
- Modified server.js to register cluster routes
- Enhanced cron-mcp.js with cluster-aware scheduling
- Updated AgentsPage to display user's clusters
- Extended packs-api.ts with cluster creation function

### Security
- Rate limiting prevents abuse
- Authentication required for all cluster operations
- User isolation: users can only access their own clusters
- Database WAL mode ensures data integrity

### Performance
- SQLite WAL mode for concurrent read/write efficiency
- Indexed queries for common operations
- In-memory rate limiter with automatic cleanup
- Efficient database serialization

### Infrastructure
- New database file: `clusters.db` in data directory
- No new npm dependencies required
- Uses existing better-sqlite3 and express

---

## [Unreleased]

### Planned
- User-cluster relationship in database
- Admin dashboard for cluster management
- Cluster templates marketplace
- Advanced execution policies (dependencies, ordering)
- Real-time monitoring dashboard
- Backup/restore functionality
- Performance metrics and alerting

### Under Consideration
- Multi-region deployment support
- Distributed rate limiting with Redis
- GraphQL API alternative
- WebSocket events for real-time updates

---

*For more details, see the documentation in the `docs/` directory.*
