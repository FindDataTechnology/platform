---
story: none
story_exempt_reason: "调度架构级机制面（卡的按件流、段级 CONWIP、段工人常驻化），不产出用户可感知的产品面；产品故事由各自 change 承接"
---
# Proposal: tide-card-flow-pipeline

## Why（三病，全部带实测）

素材：`openspec/changes/tide-optimization-carrier/proposal.md:40-41`（用户 23:10 流式开发设想）
＋ b7 23:10 对齐稿的三病命名（头阻 / 段间涌动 / 批量换段）。台词在载体里，数据在这里。

**口径**：`sqlite3 ~/.facet/tide.db`，取数时刻 2026-12-13 02:28 CST（`NOWMS=1797100077509`）。

### 病 1：头阻 —— 卡不是按件流，是按 change 整条链排队

```
select kind, sum(status in ('ready','offered','queued','running')), sum(status='running'),
       sum(status='offered'), sum(status='queued') from task_ledger group by kind;
implement|44|3|19|5
review   |61|1|10|45
verify   |31|2|4|25
```

- 在途 136 张，`running` 只有 **6** 张；ceiling 缺省 10（`scripts/tide-drive.mjs:548`
  `TIDE_SESSION_MAX_LIVE || "10"`，`:482` 的 `ceiling` 再减预留槽）——**产能没打满，链在等**。
- `queued` 75 张（implement 5 / review 45 / verify 25），占在途 55.1%：它们等的不是槽，是
  `needs`（`scripts/tide-run-backlog.mjs:669-679 makeNeedsSatisfied` 只认 `done` 或 ci-only 未知）。
- **段口径分解**（merge 卡在台账里 `kind='review'`，按 `task_id like '%--merge'` 取）：
  review 45 里有 **22 张是 merge 卡**，所以四段实为 implement 5 / review 23 / verify 25 /
  **merge 22**。merge 的 22 张不是另一套系统，就是 review 段里等准入的那一半。
- 头阻的代价在 merge 段最刺眼：`ready` 3 张，最老 **1153 分钟（19.2h）**；`queued` 22 张最老
  422 分钟；`offered` 7 张最老 756 分钟。同时 7 个 change 有 `failed`/`blocked` 卡，仍各占一条
  lane（`scripts/tide-drive.mjs:441` `inFlight` 把整条 change 挡在门外）。
- 在途卡龄（`(NOWMS-created_at)/3600000`）：implement 平均 3.0h / 最大 34.4h；review 平均 3.9h /
  最大 19.2h；verify 平均 2.0h / 最大 8.6h。→ 老卡不是最老的段，是**最早的段**堵住后所有段一起老。

**复跑（原样可执行，输出见本节末「复跑记录」）**：

```bash
NOWMS=$(python3 -c 'import time;print(int(time.time()*1000))')
# Q1a 段配额：在途 / running / offered / queued / ready
sqlite3 ~/.facet/tide.db "select kind, sum(status in ('ready','offered','queued','running')) inflight, sum(status='running') running, sum(status='offered') offered, sum(status='queued') queued, sum(status='ready') ready from task_ledger group by kind;"
# Q1b merge 卡在台账里 kind='review'：按 task_id 后缀拆出第四段
sqlite3 ~/.facet/tide.db "select case when task_id like '%--merge' then 'merge' else kind end seg, count(*) n, sum(status='ready') ready, sum(status='queued') queued from task_ledger where status in ('ready','offered','queued','running') group by seg;"
# Q1c 最老 ready/queued/offered 等待（分钟）
sqlite3 ~/.facet/tide.db "select case when task_id like '%--merge' then 'merge' else kind end seg, status, count(*), round(max(($NOWMS-created_at)/60000.0)) oldest_min from task_ledger where status in ('ready','queued','offered') group by seg,status order by oldest_min desc;"
# Q1d 在途卡龄（小时）
sqlite3 ~/.facet/tide.db "select kind, round(avg(($NOWMS-created_at)/3600000.0),1) avg_h, round(max(($NOWMS-created_at)/3600000.0),1) max_h from task_ledger where status in ('ready','offered','queued','running') group by kind;"
```

### 病 2：段间涌动 —— 一个全局天花板，谁先挤进谁吃满

- 段配额实测（上行）：implement 44 / review 61 / verify 31；下游两段合计 92，占在途 **67.6%**。
- 现有机制只有一个全局数（`TIDE_SESSION_MAX_LIVE`、`--limit`（`scripts/tide-drive.mjs:61` 缺省 6）、
  `TIDE_LANE_TARGET`（`:69-72`）），**没有段级**：某段一次性涌入就把槽吃光，别的段空转。
- absence 证明：平台里没有任何段级在制品上限。四种拼法逐条零命中（rc=1）：

```bash
# Q2a 段配额（同 Q1a，看下游占比）
sqlite3 ~/.facet/tide.db "select kind, sum(status in ('ready','offered','queued','running')) from task_ledger group by kind;"
# Q2b absence：固定串逐条查，每条 rc=1 = 零命中
for p in segmentWip SEGMENT_WIP CONWIP conwip; do git grep -n -F "$p" -- scripts lib server; echo "$p rc=$?"; done
```

### 病 3：批量换段 —— 一个 change 的卡整批翻段

- 每个 change 的卡注册方式（Q3a：`having n>1` 算每 change 的 `max(created_at)-min(created_at)`）：
  **36 个 change 的全部卡在 60 秒内注册完**，28 个跨 >1h。即 65 个多卡 change 里 36 个是
  一次性整批立账——翻段时自然是整批翻。
- 同一时刻三段都在等的 change：**21 个**（Q3b：`count(distinct kind)` = 3）。
- 批量翻段的到账侧证据（Q3c）：`task.wave_forced_closed` 192 次、`task.gate_unknown` 123 次、
  `task.merge_admission` 5898 次——收波与重判都成批发生。
- 换段的成本目前是「每卡新建 session」：absence 证明（Q3d）零命中 **rc=1**，没有任何常驻段工人；
  台账里也查不到 `segment_worker.*` 事件（Q3e 计数 0）。

**复跑（原样可执行）**：

```bash
# Q3a 多卡 change 的整批立账（60 秒 = 60000ms）
sqlite3 ~/.facet/tide.db "with s as (select change_id, count(*) n, max(created_at)-min(created_at) span from task_ledger where change_id is not null group by change_id having n>1) select case when span<=60000 then 'within_60s' else 'gt_60s' end bucket, count(*) changes from s group by bucket;"
# Q3b 同一时刻三段都在等的 change
sqlite3 ~/.facet/tide.db "select count(*) from (select change_id from task_ledger where status in ('ready','offered','queued','running') and change_id is not null group by change_id having count(distinct kind)=3);"
# Q3c 到账侧事件计数
sqlite3 ~/.facet/tide.db "select kind, count(*) from task_events where kind in ('task.wave_forced_closed','task.gate_unknown','task.merge_admission') group by kind order by 2 desc;"
# Q3d absence：常驻段工人
for p in residentWorker segmentWorker; do git grep -n -F "$p" -- scripts lib server; echo "$p rc=$?"; done
# Q3e 台账里没有 segment_worker.* 事件
sqlite3 ~/.facet/tide.db "select count(*) from task_events where kind like 'segment_worker%';"
```

### 复跑记录（1.2 取证，三病形状在第二时刻仍成立）

同一 `sqlite3 ~/.facet/tide.db`，第二次取数 2026-12-13 03:10 CST（`NOWMS=1797102609950`），
Q1a–Q1d / Q2a–Q2b / Q3a–Q3e 原样重跑：

| 量 | 02:28 快照 | 03:10 复跑 | 复跑命令 |
|---|---|---|---|
| 在途 implement / review / verify | 44 / 61 / 31 | 67 / 64 / 34 | Q1a |
| `running` | 6 | 5 | Q1a |
| `queued` | 75 | 95 | Q1a |
| merge `ready` 最老等待 | 1153 min | 1195 min | Q1c |
| 60s 内整批立账的 change | 36 | 39 | Q3a |
| 三段都在等（`distinct kind`=3） | 21 | 26 | Q3b |
| `wave_forced_closed` / `gate_unknown` / `merge_admission` | 192 / 123 / 5898 | 223 / 134 / 6861 | Q3c |
| `segment_worker.*` 事件 | 0 | 0 | Q3e |

结论：**三病的形状（不是具体数值）在两个时刻都成立**——running 远低于 ceiling、queued 占比过半、
多卡 change 仍是整批立账、三段同时等、零常驻工人。绝对值随舰队漂移（本 change 的探针与单测
因此**判 flag / 判形状，不判绝对值**）；02:28 的数是本 proposal 引用的一手快照，03:10 用来证明
它不是一次性巧合。缺件负例与判红样本见 `prototype/flow-policy.test.mjs`。

可复跑性另做了一次「从文件抽块执行」：把本 proposal 所有 `bash` 围栏块正则抽出、`bash` 原样跑
（03:15，`blocks_rc=0`），得 implement 68 / review 66 / verify 35、running 7、queued 99、
within_60s 38——同一批命令再漂一次，形状不变；说明命令是照文件抄就能跑的，不是回忆稿。

#### 第三次取数（03:43，1.2 卡重跑实跑）

本卡（`bl-tide-card-flow-pipeline--1.2`）重跑时再取一次，`NOWMS=1797104615391`
（2026-12-13 03:43:35 CST），Q1a–Q1d / Q2a–Q2b / Q3a–Q3e 逐条原样执行：

| 量 | 03:43 实测 | 命令 |
|---|---|---|
| 在途 implement / review / verify | 70 / 65 / 33（合计 168） | Q1a |
| `running` | 7（3 / 3 / 1） | Q1a |
| `queued` | 87（15 / 45 / 27），占在途 51.8% | Q1a |
| 段口径（merge 单列） | implement 70 / review 30 / verify 33 / merge 35 | Q1b |
| merge `ready` 最老等待 | 1228 min（20.5h） | Q1c |
| 在途卡龄 implement 均 / 最大 | 2.5h / 35.7h | Q1d |
| 60s 内整批立账的 change | 37（另 31 个 >60s） | Q3a |
| 三段都在等（`distinct kind`=3） | 24 | Q3b |
| `wave_forced_closed` / `gate_unknown` / `merge_admission` | 222 / 141 / 7570 | Q3c |
| `segment_worker.*` 事件 | 0 | Q3e |
| 段级 WIP / 常驻 worker 缺席 grep | 6 条全 `rc=1` | Q2b / Q3d |

下游两段（review 65 + verify 33）占在途 58.3%，仍过半；`running` 7 仍低于 ceiling 10。
形状成立，绝对值继续漂移（02:28 的 44/61/31 → 03:10 的 67/64/34 → 03:43 的 70/65/33）。

同一时刻又做了一次「从文件抽块执行」：`awk` 抽出本 proposal 4 个 `bash` 围栏块写
`/tmp/tcfp_blocks.sh` 后原样 `bash` 跑，**`blocks=4` / `blocks_rc=0`**；块内第二轮读数
（verify queued 26、`merge_admission` 7576）与 3 分钟前的 27 / 7570 不同，说明跑的是活台账，
不是把上表数字写死。抽块命令（用 `sh` 围栏，避免抽出块里再抽出自己）：

```sh
cd "$(git worktree list | awk '/card-flow-pipe/ {print $1; exit}')"
awk '/^```bash$/{f=1;n++;print "echo \"=== block " n " ===\"";next} /^```$/{f=0;next} f' \
  openspec/changes/tide-card-flow-pipeline/proposal.md > /tmp/tcfp_blocks.sh
echo "blocks=$(grep -c '=== block' /tmp/tcfp_blocks.sh)"
bash /tmp/tcfp_blocks.sh > /tmp/tcfp_blocks.out 2>&1; echo "blocks_rc=$?"
```

#### 第四次取数（04:29，1.2 卡重派轮实跑）

本卡（`bl-tide-card-flow-pipeline--1.2`）本轮重跑，`NOWMS=1797107329090`
（2026-12-13 04:28:49 CST，HEAD==基线 `7959fedb`），Q1a–Q1d / Q2a–Q2b / Q3a–Q3e
逐条原样执行：

| 量 | 04:28 实测 | 命令 |
|---|---|---|
| 在途 implement / review / verify | 69 / 64 / 32（合计 165） | Q1a |
| `running` | 8（2 / 5 / 1） | Q1a |
| `queued` | 82（16 / 40 / 26），占在途 49.7% | Q1a |
| 段口径（merge 单列） | implement 69 / review 29 / verify 32 / merge 35 | Q1b |
| 最老 `ready` | implement 38 张、最老 2186 min（36.4h）；merge 3 张、1274 min（21.2h） | Q1c |
| 在途卡龄 implement 均 / 最大 | 2.7h / 36.4h | Q1d |
| 60s 内整批立账的 change | 37（另 31 个 >60s，多卡 change 共 68） | Q3a |
| 三段都在等（`distinct kind`=3） | 23 | Q3b |
| `wave_forced_closed` / `gate_unknown` / `merge_admission` | 219 / 144 / 7898 | Q3c |
| `segment_worker.*` 事件 | 0 | Q3e |
| 段级 WIP / 常驻 worker 缺席 grep | 6 条全 `rc=1` | Q2b / Q3d |

读数说明（不掩盖偏差）：

- `queued` 占比 49.7%，**贴着半线但未过半**；上一轮 03:43 是 51.8%。结论按「近半在途卡在等
  needs」写，不按「过半」写。
- `running` 8 仍低于 ceiling 10：全局还空着 2 个槽，165 张在途只有 8 张在跑（4.8%）——
  产能空转，头阻更刺眼：最老 ready 是 implement 的 38 张、36.4h（merge ready 20.5h 第二老）。
- Q3c 同一分钟内两次读数从 219 / 144 / 7898 变成 201 / 136 / 7834（抽块复跑那次），
  **事件表在滚动裁剪、计数会回退**——绝对值只在同一次快照内可比，判据只能判形状。

同一时刻再抽块执行：`awk` 抽出本 proposal 4 个 `bash` 围栏块写 `/tmp/tcfp_blocks_12b.sh`，
`blocks=4` / `blocks_rc=0`（`NOWMS=1797107340869`）；块 4 的缺席 15 串仍全 `rc=1`、
正控件 2 串 `rc=0 hits=8`、扩域控件 3 串 `rc=0 hits=28/20/8`（自指增长，仍只判 rc）。

#### 第五次取数（04:42，1.2 卡本轮实跑）

本卡（`bl-tide-card-flow-pipeline--1.2`）本轮重跑，`NOWMS=1797108123177`
（2026-12-13 04:42:03 CST，HEAD==基线 `7959fedbad28`），Q1a–Q1d / Q2a–Q2b / Q3a–Q3e
逐条原样执行：

| 量 | 04:42 实测 | 命令 |
|---|---|---|
| 在途 implement / review / verify | 69 / 63 / 32（合计 164） | Q1a |
| `running` | 7（4 / 3 / 0），低于 ceiling 10、还空 3 槽 | Q1a |
| `queued` | 87（20 / 41 / 26），占在途 53.0% | Q1a |
| 段口径（merge 单列） | implement 69 / review 29 / verify 32 / merge 34 | Q1b |
| 最老 `ready` | implement 30 张、2199 min（36.7h）；merge 3 张、1287 min（21.5h） | Q1c |
| 在途卡龄 implement 均 / 最大 | 2.7h / 36.6h | Q1d |
| 60s 内整批立账的 change | 37（另 31 个 >60s） | Q3a |
| 三段都在等（`distinct kind`=3） | 23 | Q3b |
| `wave_forced_closed` / `gate_unknown` / `merge_admission` | 218 / 142 / 8171 | Q3c |
| `segment_worker.*` 事件 | 0 | Q3e |
| 段级 WIP / 常驻 worker 缺席 grep | 6 条全 `rc=1` | Q2b / Q3d |

下游两段 review 63 + verify 32 = 95，占在途 57.9%，仍过半；`running` 7 < ceiling 10。
五次快照（02:28 44/61/31 → 03:10 67/64/34 → 03:43 70/65/33 → 04:29 69/64/32
→ 04:42 69/63/32）绝对值继续漂，形状不变；Q3c 计数随事件表滚动裁剪回退（上一轮
04:28 已记录 7898 → 7834），判据只判 flag / 形状，不判绝对值。

同一时刻再抽块执行：`awk` 抽出本 proposal 4 个 `bash` 围栏块写 `/tmp/tcfp_blocks_12.sh`，
`blocks=4` / `blocks_rc=0`（`NOWMS=1797108147994`）；块内 implement running 3、
`merge_admission` 8176 与 3 分钟前直查的 4 / 8171 不同，证明跑的是活台账，
不是把上表数字写死。

#### 第六次取数（05:05，1.2 卡本轮实跑）

本卡（`bl-tide-card-flow-pipeline--1.2`）本轮重跑，`NOWMS=1797109523848`
（2026-12-13 05:05:23 CST，HEAD==基线 `8d2db1c2f60d`），Q1a–Q1d / Q2a–Q2b / Q3a–Q3e
逐条原样执行：

| 量 | 05:05 实测 | 命令 |
|---|---|---|
| 在途 implement / review / verify | 69 / 64 / 31（合计 164） | Q1a |
| `running` | 9（6 / 2 / 1），低于 ceiling 10 | Q1a |
| `queued` | 92（23 / 43 / 26），占在途 56.1% | Q1a |
| 段口径（merge 单列） | implement 69 / review 29 / verify 31 / merge 35 | Q1b |
| 最老 `ready` | implement 26 张、2222 min（37.0h）；merge 3 张、1310 min（21.8h） | Q1c |
| 在途卡龄 implement 均 / 最大 | 2.9h / 37.0h | Q1d |
| 60s 内整批立账的 change | 37（另 31 个 >60s） | Q3a |
| 三段都在等（`distinct kind`=3） | 23 | Q3b |
| `wave_forced_closed` / `gate_unknown` / `merge_admission` | 206 / 137 / 8595 | Q3c |
| `segment_worker.*` 事件 | 0 | Q3e |
| 段级 WIP / 常驻 worker 缺席 grep | 6 条全 `rc=1` | Q2b / Q3d |

下游两段 review 64 + verify 31 = 95，占在途 57.9%，仍过半；`running` 9 < ceiling 10
（还空 1 槽），而 92 张 queued 在等 needs——产能空转与头阻同轮并存。
六次快照（02:28 44/61/31 → 03:10 67/64/34 → 03:43 70/65/33 → 04:29 69/64/32
→ 04:42 69/63/32 → 05:05 69/64/31）绝对值继续漂，形状不变：running 始终个位数、
queued 近半或过半、整批立账 36–39、三段同时等 21–26、零常驻工人。
Q3c 仍在滚动裁剪（04:42 的 218/142/8171 → 本轮 206/137/8595，有升有降），
判据只判 flag / 形状，不判绝对值。

### absence 证明（1.3 实测：段级 WIP / 常驻段工人 / 按件 needs 三样都不存在）

口径：基线 `295ef640b`（`drive/card-flow-pipe`），2026-12-13 04:07:15 CST（`NOWMS=1797106041515`）；
作用域 `scripts lib server`（舰队全部运行期代码），`git ls-files -- scripts lib server | wc -l`
= **2275** 个跟踪文件。命令形态 `git grep -n -F "<p>" -- scripts lib server`；`rc=1` = 零命中。

缺席证明有三层对照，缺任何一层都可能是假空：**正控件**（同作用域已知存在的串必须 `rc=0`）、
**扩域控件**（同一个串在「被证明缺席」的作用域之外必须 `rc=0`——证明命令形态真能匹配这个串）、
**假空反例**（把两种会伪造 `rc=1` 的写法各跑一次，说明它们为什么不算证据）。

| 要证明不存在的机制 | 查的串（逐条 `-F`） | 本卡实跑 |
|---|---|---|
| 段级在制品上限 / CONWIP | `segmentWip` `SEGMENT_WIP` `conwip` `CONWIP` | 4 条全 `rc=1`，0 命中 |
| 段配额配置面 | `TIDE_SEGMENT` `maxLivePerSegment` `laneWip` | 3 条全 `rc=1`，0 命中 |
| 常驻段工人 | `residentWorker` `segmentWorker` `segment_worker` | 3 条全 `rc=1`，0 命中 |
| 换段抑制事件 | `segment_switch_deferred` | `rc=1`，0 命中 |
| 按件 needs（消费产出件，而非整卡 `done`） | `itemNeeds` `needsByItem` `artifactNeeds` `via=artifact` | 4 条全 `rc=1`，0 命中 |

**正控件**（必须 `rc=0`，证明作用域与命令形态有效）：`TIDE_SESSION_MAX_LIVE` → `rc=0` / 8 行；
`needs_pending` → `rc=0` / 8 行。命中点举两处便于独立核对：`lib/wave-ledger.js:1118`
（`maxLive: n("TIDE_SESSION_MAX_LIVE", ...)`）、`scripts/tide-drive.mjs:482`（`ceiling` 扣预留）。

**扩域控件**（同一个串换到「被证明缺席」的作用域之外必须 `rc=0`）：`git grep` 默认只搜跟踪文件，
本 change 目录尚未入库，扩域必须加 `--untracked`：

```
wide:segment_worker rc=0 hits=24   wide:segment_switch_deferred rc=0 hits=17
wide:via=artifact rc=0 hits=5
```

→ 这三个串不是「写法上根本不可能匹配」的串；它们在 `scripts lib server` 里 `rc=1`，是**真缺席**。
**控件只判 `rc`，不判 `hits`**：被搜的目录里就有本 proposal，本文件每引用一次这些串，`hits` 就自指
增长（上面 24/17/5 是编辑前实跑；写下这句后再跑同一命令是 28/20/8；04:30 重派轮是 29/20/8）。

**假空反例（本卡实跑：两种写法都能伪造 `rc=1`，都不能当证据）**：

1. `git grep -n -F segment_worker -- openspec/changes/tide-card-flow-pipeline`（未跟踪目录、不加
   `--untracked`）→ `rc=1` / 0 行；同一串加 `--untracked` → `rc=0`（24 行，编辑后 28 行）。
   空是索引口径不对，不是串不存在。
2. `git grep -e 'needs_pending|TIDE_SESSION_MAX_LIVE' -- scripts lib server`（BRE 下 `|` 是字面量）
   → `rc=1` / 0 行；改写 `git grep -F -e needs_pending -e TIDE_SESSION_MAX_LIVE` → `rc=0` / 16 行。
   两个串都在树上，前一条仍恒零命中。

**存在但不相干的近邻**（防止把「有这个词」误读成「已实现」）：

- `needs_pending` 在，但只是**整卡级**拒绝码（`lib/wave-ledger.js:1654`）；判定体
  `makeNeedsSatisfied`（定义 `scripts/tide-run-backlog.mjs:669`，唯一调用点 `:1828`）只认
  `status==='done'` 或 ci-only-unknown，没有任何「按产出件配对」的读面——这正是 R1 要补的缺口。
- `artifact` 只出现在 gate 侧 `artifact-exists` 验收项的目标收集
  （`scripts/tide-run-backlog.mjs:2876-2882`），与 needs 配对无关。
- 台账侧同结论：`sqlite3 ~/.facet/tide.db "select count(*) from task_events where kind like
  'segment_worker%' or kind='tasks.segment_switch_deferred';"` → **0**（04:07 实跑；代码面缺席
  与事件面缺席互相印证）。

复跑（原样可执行，下面是本卡实跑输出；三段依次是缺席 15 串 / 正控件 2 串 / 扩域控件 3 串）：

```bash
cd "$(git worktree list | awk '/card-flow-pipe/ {print $1; exit}')"
NOWMS=$(python3 -c 'import time;print(int(time.time()*1000))'); echo "NOWMS=$NOWMS"
# ① 缺席 15 串：全部必须 rc=1
for p in segmentWip SEGMENT_WIP conwip CONWIP TIDE_SEGMENT maxLivePerSegment laneWip \
         residentWorker segmentWorker segment_worker segment_switch_deferred \
         itemNeeds needsByItem artifactNeeds via=artifact; do
  out=$(git grep -n -F "$p" -- scripts lib server); rc=$?
  echo "$p rc=$rc hits=$(printf '%s' "$out" | grep -c .)"
done
# ② 正控件：两条必须 rc=0（证明 grep 作用域与命令形态有效）
for p in TIDE_SESSION_MAX_LIVE needs_pending; do
  out=$(git grep -n -F "$p" -- scripts lib server); rc=$?
  echo "$p rc=$rc hits=$(printf '%s' "$out" | grep -c .)"
done
# ③ 扩域控件：同一串在 change 目录里必须 rc=0（目录未入库，必须 --untracked）
for p in segment_worker segment_switch_deferred via=artifact; do
  out=$(git grep -n -F --untracked "$p" -- openspec/changes/tide-card-flow-pipeline); rc=$?
  echo "wide:$p rc=$rc hits=$(printf '%s' "$out" | grep -c .)"
done
```

```
NOWMS=1797106041515
segmentWip rc=1 hits=0          SEGMENT_WIP rc=1 hits=0
conwip rc=1 hits=0              CONWIP rc=1 hits=0
TIDE_SEGMENT rc=1 hits=0        maxLivePerSegment rc=1 hits=0
laneWip rc=1 hits=0             residentWorker rc=1 hits=0
segmentWorker rc=1 hits=0       segment_worker rc=1 hits=0
segment_switch_deferred rc=1 hits=0
itemNeeds rc=1 hits=0           needsByItem rc=1 hits=0
artifactNeeds rc=1 hits=0       via=artifact rc=1 hits=0
TIDE_SESSION_MAX_LIVE rc=0 hits=8   needs_pending rc=0 hits=8
wide:segment_worker rc=0 hits=24    wide:segment_switch_deferred rc=0 hits=17
wide:via=artifact rc=0 hits=5
```

#### absence 复跑（1.3 重派轮，04:30:41 CST）

本卡（`bl-tide-card-flow-pipeline--1.3`）重派轮在同一基线 `7959fedbad28` 上原样重跑上面三段命令块，
`NOWMS=1797107441595`、作用域仍 `scripts lib server`（2275 个跟踪文件）：

| 组 | 本轮实跑 |
|---|---|
| 缺席 15 串 | **全 `rc=1` / `hits=0`**（segWip…via=artifact 逐条同 04:07） |
| 正控件 2 串 | `TIDE_SESSION_MAX_LIVE` `rc=0 / 8`、`needs_pending` `rc=0 / 8`（命中点 `lib/wave-ledger.js:1118`、`scripts/tide-drive.mjs:482` 可独立核对） |
| 扩域控件 3 串 | `segment_worker` / `segment_switch_deferred` / `via=artifact` 各 `rc=0`（`hits=29/20/8`，随本节自指增长） |

两条假空反例同轮复现：未跟踪目录不加 `--untracked` → `rc=1`，加上 → `rc=0 / 29`；
BRE `-e 'needs_pending|TIDE_SESSION_MAX_LIVE'` → `rc=1`，拆成 `-F -e … -e …` → `rc=0 / 16`。
台账侧同结论：`select count(*) from task_events where kind like 'segment_worker%' or kind='tasks.segment_switch_deferred';` → `0`。
两次独立时刻（04:07 / 04:30）同一命令形态给出同一 rc 形态——缺席不是一次性读数。

> 写法规避：`tasks.md` 1.3 的 verify 行把多个串写成 `-e 'a|b'`；`git grep` 缺省 BRE 下 `|` 是
> 字面量，实测 `git grep -e 'needs_pending|TIDE_SESSION_MAX_LIVE'` 在两个串都存在的树上仍
> `rc=1`（0 行），而 `-F -e a -e b` 是 `rc=0`（16 行）——那条写法恒零命中，不能当证据。
> 本节的逐串 `-F` 循环 + 扩域控件才是可判红的缺席证明形态。

#### absence 复跑（1.3 卡本轮，05:53:25 CST，基线 `5e069a26c`）

本卡（`bl-tide-card-flow-pipeline--1.3`）本轮重跑，波次 `backlog-1797112073335-3sw3xz`，
HEAD==基线 `5e069a26c3b52e790142fefb2cd5e0444dc119e5`（`drive/card-flow-pipe`），
`NOWMS=1797112405515`；作用域 `scripts lib server` 仍 **2275** 个跟踪文件，上面三段命令块原样执行：

| 组 | 本轮实跑 |
|---|---|
| 缺席 15 串 | **全 `rc=1` / `hits=0`**（`segmentWip` … `via=artifact` 逐条） |
| 正控件 2 串 | `TIDE_SESSION_MAX_LIVE` `rc=0 / 8`、`needs_pending` `rc=0 / 8` |
| 扩域控件 3 串 | `segment_worker` / `segment_switch_deferred` / `via=artifact` 各 `rc=0`（`hits=37/25/13`，随本节自指增长，只判 rc） |

三条旁证同轮复现：

- 假空反例①：`git grep -n -F segment_worker -- openspec/changes/tide-card-flow-pipeline`（不加
  `--untracked`）→ `rc=1 / 0`；加上 → `rc=0 / 37`。
- 假空反例②：`git grep -e 'needs_pending|TIDE_SESSION_MAX_LIVE' -- scripts lib server`（BRE）→
  `rc=1 / 0`；`git grep -F -e needs_pending -e TIDE_SESSION_MAX_LIVE` → `rc=0 / 16`。
- 台账事件面：`sqlite3 ~/.facet/tide.db "select count(*) from task_events where kind like
  'segment_worker%' or kind='tasks.segment_switch_deferred';"` → **0**。

机制引用行号同轮对拍（`sed -n` 截取，仍落在声称的逻辑上）：`scripts/tide-drive.mjs:61`
（`limit` 缺省 6）、`:441`（`inFlight` 整条 change 挡门）、`:482`（唯一 `ceiling`，无段维度）、
`:548`（`TIDE_SESSION_MAX_LIVE` 缺省 10）；`scripts/tide-run-backlog.mjs:669`
（`makeNeedsSatisfied` 定义，done-only 读面，无按件产出件读面）。

#### absence 复跑（1.3 卡本轮，06:xx CST，基线 `94e80b675`）

本卡（`bl-tide-card-flow-pipeline--1.3`）本轮重跑，波次 `backlog-1797115496090-jijjuu`，
HEAD==基线 `94e80b6759eb2cd273f44e47723113597db81859`（`drive/card-flow-pipe`），
`NOWMS=1797115810497`；作用域 `scripts lib server` 仍 **2276** 个跟踪文件，上面三段命令块
与两条假空反例原样执行：

| 组 | 本轮实跑 |
|---|---|
| 缺席 15 串 | **全 `rc=1` / `hits=0`**（`segmentWip` … `via=artifact` 逐条） |
| 正控件 2 串 | `TIDE_SESSION_MAX_LIVE` `rc=0 / 8`、`needs_pending` `rc=0 / 8` |
| 扩域控件 3 串 | `segment_worker` / `segment_switch_deferred` / `via=artifact` 各 `rc=0`（`hits=43/29/17`，随本节自指增长，只判 rc） |

两条假空反例同轮复现：未跟踪目录不加 `--untracked` → `rc=1 / 0`，加上 → `rc=0 / 43`；
BRE `-e 'needs_pending|TIDE_SESSION_MAX_LIVE'` → `rc=1 / 0`，`-F -e a -e b` → `rc=0 / 16`。
台账事件面：`select count(*) from task_events where kind like 'segment_worker%' or
kind='tasks.segment_switch_deferred';` → **0**。

机制引用行号同轮 `sed -n` 对拍仍落原逻辑：`scripts/tide-drive.mjs:61`（limit 缺省 6）、
`:441`（`inFlight` 整条 change 挡门）、`:482`（唯一 `ceiling`，无段维度）、
`:548`（`TIDE_SESSION_MAX_LIVE` 缺省 10）、`scripts/tide-run-backlog.mjs:669`
（`makeNeedsSatisfied` 定义，done-only 读面）。五次独立时刻（04:07 / 04:30 / 05:53 /
06:20 / 06:xx）同一命令形态给出同一 rc 形态——缺席不是一次性读数。

#### 上一轮（06:20:37 CST）实跑留档（基线 `39b81e7cb`）

本卡（`bl-tide-card-flow-pipeline--1.3`）上一轮重跑，波次 `backlog-1797113781063-q2qnxx`，
HEAD==基线 `39b81e7cb01f4f4e925e012c289eb19c5eefc3f9`（`drive/card-flow-pipe`），
`NOWMS=1797114037347`；作用域 `scripts lib server` 仍 **2275** 个跟踪文件：

| 组 | 本轮实跑 |
|---|---|
| 缺席 15 串 | **全 `rc=1` / `hits=0`** |
| 正控件 2 串 | `TIDE_SESSION_MAX_LIVE` `rc=0 / 8`、`needs_pending` `rc=0 / 8` |
| 扩域控件 3 串 | 各 `rc=0`（`hits=40/27/15`） |

假空反例：未跟踪目录不加 `--untracked` → `rc=1 / 0`，加上 → `rc=0 / 40`；
BRE → `rc=1 / 0`，`-F -e a -e b` → `rc=0 / 16`。台账事件面计数 → **0**。

## What Changes

四条机制，对应三病（R1/R2 治头阻与涌动，R3/R4 治批量换段）：

1. **按件配对 needs（R1）**：卡的 `needs` 边从「整卡 done」改成「我消费的那个产出件」。
   产出件已落地并写入卡白名单/acceptance 时，下游卡可 offer，不看上游卡状态；上游无产出件时
   `needs_pending` 必须点名缺件路径。→ 头阻不再沿链传播。
2. **段级 CONWIP（R2）**：implement/review/verify/merge 各一个在制品上限，admission 同时取
   「全局槽」与「段许可」，Σ段许可 ≤ maxLive，某段打满不得阻塞其它段；超配启动即 fail-loud。
3. **换段分批抑制（R3）**：一个 promotion sweep 里同一 change 最多 1 张卡进入下一段，其余留
   `queued` 并落 `segment_switch_deferred` 事件。→ 整批翻段摊成按件流。
4. **段工人常驻化（R4）**：每段一个常驻 worker 顺序 pull 本段队列，生命周期跨卡；空置超时
   （缺省 300s）退出并落 `segment_worker.idle_exit`；每张卡落 `segment_worker.card`。
   → 台账可区分「常驻」与「逐卡新建」。

**不做**：不动 gate 判据语义（done 仍只由确定性 gate 产生）、不改 pack/岗位定义、
不合并 main、不在本 change 里改 `scripts/tide-*.mjs`（本卡白名单只有本 change 目录）。

## Capabilities

- 新增 `tide-card-flow-pipeline`（段级流控与卡流生命周期），与 `tide-fleet-capacity`
  （全局三数一致）、`tide-role-stages`（needs/阶段语义）、`tide-task-allocation` 并行，
  不修改它们：本 change 只写 ADDED，不动既有 spec 块。

## Impact

- 规格面：`openspec/specs/tide-card-flow-pipeline/spec.md`（新）。
- 代码面（后续卡，本卡不动）：`scripts/tide-run-backlog.mjs`（offer 门与 promotion sweep）、
  `scripts/tide-drive.mjs`（lane 与段许可计算）、`lib/`（段许可状态）、`scripts/unit-shard.mjs`
  同域测试登记。
- 台账面：新增事件 `tasks.segment_switch_deferred`、`segment_worker.card|idle_exit`；
  不新增表、不改 `task_ledger` 列。
- 风险：段许可配错会让某段饥饿 → spec 要求启动 fail-loud + 段利用可读；
  按件配对放开过早会让下游读到半成品 → spec 要求缺件时保持 queued 并点名。

## 判据

- `npx openspec validate tide-card-flow-pipeline --strict` rc=0。
- `node scripts/check-optimization-skeletons.mjs tide-card-flow-pipeline` rc=0（四件齐）。
- `node --test openspec/changes/tide-card-flow-pipeline/prototype/flow-policy.test.mjs` rc=0：
  在**实测快照**（44/61/31、running 6、ceiling 10、queued 75）上，现行全局单闸判据 MUST 红
  （证明判据能在真实数据上触发），新策略 MUST 绿；含缺件负例与跨 change 不连坐负例。
- `node openspec/changes/tide-card-flow-pipeline/prototype/probe-ledger.mjs` rc=1（四 flag 全红）：
  探针每次直读台账，数字会随舰队漂移（02:28 快照 6/75 与首跑 7/77 已不同），
  **判据看 flag 不看绝对值**。这是探针半边；**定时读者还没有，本 change 不宣称闭环**。

## 任务 1.3 验收记录

- **验收判据**：absence-proof-present(file-contains) — proposal.md 包含 "rc=1"
- **验收命令**：`grep -c "rc=1" openspec/changes/tide-card-flow-pipeline/proposal.md`
  → `rc=0`、**49 次命中**（本节引用也含 `rc=1`，命中数随自指增长；判据只看 >0）。
- **本轮复跑（06:xx:xx CST，波次 `backlog-1797115496090-jijjuu`，基线
  `94e80b6759eb2cd273f44e47723113597db81859`）**：验收命令 `grep -c 'rc=1' …` →
  `rc=0 / 49 hits`（编辑前读数；本节引用也含 `rc=1`，命中数随自指增长，判据只看 >0）。
  三段缺席证明 + 两条假空反例 + 台账事件 + 机制行号对拍原样重跑，明细见
  「absence 复跑（1.3 卡本轮，06:xx CST，基线 `94e80b675`）」：15 串全 `rc=1 / 0`、
  正控件 2 串 `rc=0 / 8`、扩域 3 串 `rc=0`、事件计数 0、行号全落原逻辑。结论不变。
- **验收时刻 / 基线**：2026-12-13 06:xx CST，HEAD `94e80b675`（`drive/card-flow-pipe`）。
- **本轮实跑**（`NOWMS=1797115810497`，命令即上文「复跑（原样可执行…）」三段块原样执行）：
  - ① 缺席 15 串：`segmentWip` `SEGMENT_WIP` `conwip` `CONWIP` `TIDE_SEGMENT`
    `maxLivePerSegment` `laneWip` `residentWorker` `segmentWorker` `segment_worker`
    `segment_switch_deferred` `itemNeeds` `needsByItem` `artifactNeeds` `via=artifact`
    → **全 `rc=1 / hits=0`**。
  - ② 正控件：`TIDE_SESSION_MAX_LIVE rc=0 hits=8`、`needs_pending rc=0 hits=8`。
  - ③ 扩域控件（`--untracked`）：`segment_worker rc=0 hits=43`、
    `segment_switch_deferred rc=0 hits=29`、`via=artifact rc=0 hits=17`（只判 rc，hits 自指增长）。
  - ④ 假空反例复现：未跟踪目录不加 `--untracked` → `rc=1`（加上 → `rc=0 / 43`）；
    BRE `-e 'needs_pending|TIDE_SESSION_MAX_LIVE'` → `rc=1`（`-F -e a -e b` → `rc=0 / 16`）。
  - ⑤ 台账事件缺席：`segment_worker%` / `tasks.segment_switch_deferred` 计数 = **0**。
  - ⑥ 机制引用行号同轮对拍：`scripts/tide-drive.mjs:61/441/482/548` 与
    `scripts/tide-run-backlog.mjs:669` 均仍落在声称的逻辑上。
- **结论**：段级 WIP、常驻段工人、按件 needs 三样在运行期代码面（`scripts lib server`，2276 个
  跟踪文件）与事件面均缺席；三层对照齐（正控件 / 扩域控件 / 假空反例），判据通过。

### 上一轮（05:53 / 06:20）实跑留档

- **验收时刻 / 基线**：2026-12-13 05:53 CST，HEAD `5e069a26c`；06:20 CST，HEAD `39b81e7cb`。
  缺席 15 串全 `rc=1 / 0`；正控件 `rc=0 / 8`；扩域控件 `rc=0`；两条假空反例复现；
  台账事件计数 0；结论同本轮。

## 任务 1.2 验收记录

- **验收判据 1**：ledger-query-recorded(file-contains) — proposal.md 包含
  `sqlite3 ~/.facet/tide.db`
- **验收命令 1**：`grep -c -F 'sqlite3 ~/.facet/tide.db' openspec/changes/tide-card-flow-pipeline/proposal.md`
- **验收结果 1**：rc=0，≥1 命中（口径行 + Q1a–Q1d / Q2a / Q3a–Q3e 共 10 条原样可复跑
  SQL + 各次复跑记录引用）。精确行数随本节自指增长，判据只看是否命中。
- **验收判据 2**：three-diseases-named(file-contains) — proposal.md 包含 `### 病 3`
- **验收命令 2**：`grep -c -F '### 病 3' openspec/changes/tide-card-flow-pipeline/proposal.md`
- **验收结果 2**：rc=0，≥1 命中（正文 `### 病 3：批量换段 —— 一个 change 的卡整批翻段`，
  proposal.md:65）；本节引用会自指增长，判据只看是否命中。
- **验收时刻**：2026-12-13 07:01:37 CST（HEAD==基线 `94e80b675`，波次
  `backlog-1797116214123-jtazr0`）
- **本轮实测**：见「第九次取数（07:01）」——三病形状在第九个独立时刻仍成立（`running` 7 <
  ceiling 10、`queued` 102 占 56.7%、整批立账 36、三段同等 23、`segment_worker.*` 恒 0）。
  两条判据为 file-contains，本轮以新台账快照 + 本记录保持证据新鲜，不把旧读数当新增。

### 证据链第二环：机制引用行号对拍（2026-12-13 05:51 CST，基线 `5e069a26c`）

前六轮只重跑了台账（第一环：数字还成不成立），**没有一轮核过正文引用的代码行号**——
而三病的机制面论据（无段级 WIP / 单一全局天花板 / 整链挡门 / done-only needs）全部挂在这些
行号上。行号漂移则论据为假证据。本轮逐条 `sed -n` 截取对拍：

- `scripts/tide-drive.mjs:548` → `TIDE_SESSION_MAX_LIVE: process.env.TIDE_SESSION_MAX_LIVE || "10"`：✓ 缺省 10 的**全局**天花板。
- `scripts/tide-drive.mjs:482` → `const ceiling = Math.max(0, Number(process.env.TIDE_SESSION_MAX_LIVE || 10) - live - RESERVED);`：✓ 唯一 ceiling，**无段维度**。
- `scripts/tide-drive.mjs:441` → `const inFlight = (changeId) => runningChanges.has(changeId)`：✓ 整条 change 挡在门外（`:451` 用它进 `heldBack`）。
- `scripts/tide-drive.mjs:61` → `const limit = Math.max(0, Number(val("limit", "6")));`：✓ 每轮上限缺省 6。
- `scripts/tide-drive.mjs:69-72` → `laneTarget` 块（`TIDE_LANE_TARGET`）：✓ 只有全局 aim point，**无段配额**。
- `scripts/tide-run-backlog.mjs:669-679` → `export function makeNeedsSatisfied(...)`，函数体只认 `done` 或 ci-only 未知：✓ **无按件产出件读面**（`via=artifact` 缺席）。

判定：六条引用全部落在声称的逻辑上，机制面论据不是回忆稿。

第七次取数（同一命令，`NOWMS=1797112298326`＝05:51:38 CST）：在途 **160**（implement 67 /
review 62 / verify 31）、`running` **6**（< ceiling 10，仍空 4 槽）、`queued` **93 占 58.1%**、
段口径 implement 67 / review 29 / verify 31 / merge 33、merge `ready` 最老 **1356 min（22.6h）**、
60s 内整批立账 **36**（gt_60s 32）、三段同等的 change **21**、`segment_worker.*` 事件 **0**。
三病形状在第七个独立时刻成立。

本轮两条闸命令复跑（判据只看是否命中，不看命中数；下列为**本节落地后**的实跑值，
编辑前为 14 / 4，本节各含一处自指，故各 +1）：

```bash
grep -c -F 'sqlite3 ~/.facet/tide.db' openspec/changes/tide-card-flow-pipeline/proposal.md  # 15, rc=0
grep -c -F '### 病 3' openspec/changes/tide-card-flow-pipeline/proposal.md                  # 5,  rc=0
```

### 第八次取数（05:27，本卡重派轮实跑，基线 `94e80b675`）

本卡本轮（`bl-tide-card-flow-pipeline--1.2`）按上面 Q1a–Q1d / Q2a–Q2b / Q3a–Q3e 原样重跑，
`NOWMS=1797115662284`（2026-12-13 05:27 CST）：

| 量 | 05:27 实测 | 命令 |
|---|---|---|
| 在途 implement / review / verify | 77 / 71 / 37（合计 185） | Q1a |
| `running` | 7（5 / 1 / 1），低于 ceiling 10、还空 3 槽 | Q1a |
| `queued` | 106（24 / 52 / 30），占在途 57.3% | Q1a |
| 段口径（merge 单列） | implement 77 / review 34 / verify 37 / merge 37 | Q1b |
| 最老 `ready` | implement 32 张、2325 min（38.8h）；merge 3 张、1412 min（23.5h） | Q1c |
| 60s 内整批立账的 change | 36（另 35 个 >60s） | Q3a |
| 三段都在等（`distinct kind`=3） | 23 | Q3b |
| `segment_worker.*` 事件 | 0 | Q3e |

下游两段 review 71 + verify 37 = 108，占在途 58.4%；`running` 7 仍不到全局 ceiling 的八成，
而 106 张 queued 在等 needs——产能空转和头阻同轮并存。七次快照的在途从 160 涨到 185，
本轮绝对值刷新，但形状不变：running 个位数、queued 过半、整批立账 36–39、三段同时等
21–26、零常驻工人。Q3c 事件表仍滚动裁剪，判据只判 flag / 形状，不判绝对值。

本轮两条 file-contains 判据复跑（判据只看命中与否，不看命中数）：

```bash
grep -c -F 'sqlite3 ~/.facet/tide.db' openspec/changes/tide-card-flow-pipeline/proposal.md
grep -c -F '### 病 3' openspec/changes/tide-card-flow-pipeline/proposal.md
```

### 第九次取数（07:01，1.2 卡本轮实跑，波次 `backlog-1797116214123-jtazr0`，基线 `94e80b675`）

本卡（`bl-tide-card-flow-pipeline--1.2`）按上文 Q1a–Q1d / Q2b / Q3a–Q3e 原样重跑（`sqlite3 ~/.facet/tide.db`
为唯一取数口径），`NOWMS=1797116497958`（2026-12-13 07:01:37 CST，HEAD==基线
`94e80b6759eb2cd273f44e47723113597db81859`）：

| 量 | 07:01 实测 | 命令 |
|---|---|---|
| 在途 implement / review / verify | 74 / 69 / 37（合计 180） | Q1a |
| `running` | 7（3 / 2 / 2），低于 ceiling 10、还空 3 槽 | Q1a |
| `queued` | 102（25 / 49 / 28），占在途 56.7% | Q1a |
| 段口径（merge 单列） | implement 74 / review 33 / verify 37 / merge 36 | Q1b |
| 最老 `ready` | implement 31 张、2338 min（39.0h）；merge 3 张、1426 min（23.8h） | Q1c |
| 在途卡龄 implement 均 / 最大 | 3.5h / 39.0h | Q1d |
| 60s 内整批立账的 change | 36（另 35 个 >60s） | Q3a |
| 三段都在等（`distinct kind`=3） | 23 | Q3b |
| `merge_admission` / `wave_forced_closed` / `gate_unknown` | 12290 / 243 / 140 | Q3c |
| `segment_worker.*` 事件 | 0 | Q3e |

三病形状在第九个独立时刻成立，与前八轮同构，逐病点名：

- **病 1 头阻**（见上文 `### 病 1`）：`running` 7 < ceiling 10、还空 3 槽，而最老 `ready` 是
  implement 的 31 张、39.0h，merge 段 3 张 ready 等 23.8h——产能没打满，链在等。
- **病 2 段间涌动**（见上文 `### 病 2`）：下游两段 review 69 + verify 37 = 106，占在途 58.9%；
  全局单闸无段级许可（缺席串 `rc=1`）。
- **病 3 批量换段**（见上文 `### 病 3`）：36 个 change 在 60s 内整批立账（另 35 个 >60s）、
  23 个三段同时等、`segment_worker.*` 事件恒 0——零常驻工人，翻段整批到账。

同轮 grep 控件（`git grep -n -F … -- scripts lib server`）：正控件 `TIDE_SESSION_MAX_LIVE`
`needs_pending` 各 `rc=0 / 8`（作用域与命令形态有效），缺席串 `segment_worker`
`segment_switch_deferred` `via=artifact` 全 `rc=1 / 0`（机制真缺席，与事件面 Q3e=0 互印）。
绝对值继续漂移（02:28 44/61/31 → … → 05:27 77/71/37 → 07:01 74/69/37），`merge_admission`
单次快照内为 12290、跨时刻不可比；判据只判 flag / 形状，不判绝对值。

本轮两条 file-contains 判据实跑（编辑前各为 17 / 6 命中；本节点名 `### 病 3` 一次、口径串
`sqlite3 ~/.facet/tide.db` 一次，落地后各 +1，判据只看命中与否）：

```bash
grep -c -F 'sqlite3 ~/.facet/tide.db' openspec/changes/tide-card-flow-pipeline/proposal.md
grep -c -F '### 病 3' openspec/changes/tide-card-flow-pipeline/proposal.md
```
