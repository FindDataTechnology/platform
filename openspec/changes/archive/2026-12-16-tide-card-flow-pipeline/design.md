# Design: tide-card-flow-pipeline

## Context

调度面现在只有三个全局数（`scripts/tide-drive.mjs:61,69-72,477`）：`--limit`（每轮取几张，
缺省 6）、`TIDE_LANE_TARGET`（瞄准线，缺省 = ceiling）、`TIDE_SESSION_MAX_LIVE`（ceiling，
缺省 10，再减 `TIDE_RESERVED_SLOTS`）。卡的依赖是整卡级 `needs`（`tide-role-stages` 的
「台账任务携带种类与依赖」），promotion sweep 每轮把 `queued` 全部重试一遍
（`scripts/tide-run-backlog.mjs:750 offerQueuedCards`）。

这套机制在 12-12 的负载下暴露三件事（数据见 proposal）：在途 136 / running 6（产能没满）、
段配额 44/61/31（一个天花板养不出段均衡）、36 个 change 的卡 60 秒内整批立账（翻段整批翻）。

**段（segment）在本 change 的定义**：四个阶段 `implement → review → verify → merge`。
台账只有三个 `kind`（`implement`/`review`/`verify`，`task_ledger.kind`）——**merge 卡在台账里
`kind='review'`，靠 `task_id LIKE '%--merge'` 识别**（实测：`select kind,status,count(*) from
task_ledger where task_id like '%--merge' group by kind,status` 全部落在 `review`）。
所以段 ≠ `kind`：merge 段是 review kind 的一个具名子集，判据必须按 `--merge` 后缀取成员，
不能按 `kind='merge'` 取（那条查询永远 0 行）。本 change 不改定义，只给四段加「在制品上限」
与「常驻消费」两个属性。

## Goals

1. 头阻不沿链传播：下游卡只等它消费的产出件，不等整条上游链。
2. 段间不互相挤：段配额存在、可读、Σ ≤ maxLive，某段打满不阻塞别的段。
3. 换段成按件流：一个 sweep 一个 change 最多放 1 张跨段，其余延后并留痕。
4. 段工人常驻：session 数 = 段数（而非卡数），台账可区分。

**Non-goals**：不提高 maxLive；不改 gate 四项判据；不改岗位 pack；不做跨仓（cross-repo）编排。

## Decisions

### D1 按件配对的边是「产出件」，不是「上游卡」

- 每条 `needs` 边 MUST 携带 `via`：`card`（整卡，旧口径）或 `artifact`（产出件）。
- `artifact` 边成立的条件：被点名的路径在 change 目录里存在，且该路径写在上游卡的
  `file_whitelist` 或下游卡的 `acceptance.target` 里——**两个来源之一**，不接受「口头承诺」。
- 判定放在 `needsSatisfied` 的同一层（`makeNeedsSatisfied` 已有三个读面注入，加一个
  `artifactExists(path)` 读面即可对真盘复跑）。
- **拒绝的替代**：①「上游 done 才放行」保持现状——那正是头阻；②「只看上游有没有提交」——
  提交不等于产出件可用（文件可能被后续卡覆盖）；③「按时间放开」——不可判真伪。

### D2 段许可与全局槽是两道独立闸，取交集

- 状态：`segmentPermits = { implement: a, review: b, verify: c, merge: d }`，缺省
  `4/3/2/1`（合计 10 = maxLive 缺省；改一处必须同改另一处，沿用 `tide-fleet-capacity` 的
  「三数必须一致」精神，本 change 把它扩到四数）。
- admission：`free = min(全局空槽, 段空许可)`；段满时 MUST 在输出里点名
  `<segment>=<used>/<permits>`，不静默。
- Σpermits > maxLive MUST 启动即 fail-loud（rc≠0），MUST NOT 静默截断——静默截断会让
  运维以为配的就是生效的。
- 许可释放点是「卡离开该段」，即 settled（done/blocked/failed/cancelled 任一），不是 done 专属：
  blocked 卡不占许可，否则一段的 blocked 会永久吃掉名额（现网 2 张 blocked 会长占）。
- **拒绝的替代**：①只调 `--limit`/`TIDE_LANE_TARGET`——同一批卡里段的构成不受控；
  ②按 change 限并发——那还是把头阻留在 change 内；③按 harness 限并发——正交，不是段。

### D3 分批抑制按 change 计，不跨 change 连坐

- sweep 语义：`offerQueuedCards` 之后，对每个 change 统计「本 sweep 中跨段进入」的卡数，
  超过 1 的截回 `queued`，落 `task_events(kind='tasks.segment_switch_deferred')`，
  事件 detail 带 `change/segment/deferred[]`。
- 「跨段进入」= 卡的 `kind` 段与它 `needs` 上游的段不同（`implement→review→verify→merge` 前进一步）。
- 只截「进入」，不截「同段内重派」（rework 同段不排队）。
- **拒绝的替代**：①按时间窗（每分钟最多 1 张）——时钟抖动会让抑制失效且不可复跑；
  ②全局每 sweep 1 张——把健康 change 也一起冻住；③不抑制只加段配额——配额只挡总量，
  不挡瞬时整批。

### D4 常驻 worker 的判据是事件，不是「进程还在」

- 每段一个 worker：启动落 `segment_worker.start`，每卡落 `segment_worker.card`，
  空置超时落 `segment_worker.idle_exit`（缺省 300s，可配）。
- 判据可数：同一段连续 N 张卡 ⇒ `start` 1 次、`card` N 次；`running` 的 session 数不随卡数线性增长。
- 为什么用超时退出而不是永久常驻：8GB 机器上永久常驻会有 N 段 × M 仓的闲置内存；
  超时是「按需常驻」，仍满足「跨卡」判据（连续卡不重建）。
- **拒绝的替代**：①常驻到进程被 kill——不可控且无退出证据；②只缓存上下文不落事件——
  台账分不清常驻与逐卡新建，判据无法在真实数据上触发。

## Risks

| 风险 | 触发信号 | 缓解 |
|---|---|---|
| 段许可配得过紧，某段饥饿 | 某段 `used/permits` 长期 = 1 且该段 `queued` 增长 | 段利用进 `tide drive` 输出；spec 要求可读；调参走配置不发布 |
| 按件配对过早放开 | 下游卡读到半成品，review 判词指向不存在的行 | 缺件时保持 `queued` 并点名路径；产出件必须同时在上游白名单或下游 acceptance 里 |
| 分批抑制把健康 change 也冻住 | 单 change 的正常两卡链被截 | 只截「同一 sweep 内跨段进入 >1」，单卡链恒 1 张，不受影响 |
| 常驻 worker 在 8GB 机器上叠内存 | 段数 × 仓数 的闲置进程 | idle 300s 退出；worker 数与段数同阶，不与卡数同阶 |

## Migration

1. 阶段一（本 change 的 spec）：只立规格与参考策略（`prototype/` 纯函数 + 单测），
   不动 `scripts/tide-*.mjs`——本卡白名单只有本 change 目录。
2. 阶段二（后续卡）：`makeNeedsSatisfied` 加 `artifact` 读面 → 接线 `offerQueuedCards`；
   `tide-drive` 段许可；事件写入。
3. 阶段三：常驻 worker 替换逐卡 dispatch；旧路径保留一个开关（`TIDE_SEGMENT_RESIDENT=0`
   回落），观察一周后删开关。
4. 回滚：三处都读配置，回落值 = 现行行为（`needs` 全 `card`、permits = maxLive 单段、
  抑制关闭、worker 逐卡）。回滚不改数据、不迁移表。
