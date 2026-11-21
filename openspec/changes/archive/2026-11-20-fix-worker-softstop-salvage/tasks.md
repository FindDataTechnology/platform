## 1. 先证伪（红）

> **2026-11-20 治理复核：剩最后一项，阻塞类型 = 等真机。** 上线后 24h 复核，但需窗口内真跑；同日查日志无相关行，同样不可判
> 该项未完成不是因为被遗忘，是因为它**必须**在真实环境/真人参与下完成。本 change 保留在途。

- [x] 1.1 新增 `scripts/test-worker-softstop-salvage.mjs`：把 `collectTurn` 软停产出的 rejection（detail 带 `budgetSoftStop` / `elapsedMs` / `budgetMs` / `steps` / `reported:false`）灌进 worker 车道，断言结算 detail 必须含 `wrapUp` —— 在未改动实现上**必须失败**。实测失败输出：`got keys: kind,steps,lastTool,hasOutput,reported,budgetSoftStop,elapsedMs,budgetMs,softStopAtMs`（与线上 130 行逐字同形）
- [x] 1.2 同文件钉住判据不变：`budgetSoftStop ∧ reported:false ∧ isFleet` = 该补；`reported:true` / `interrupted:true` / 非舰队 = 不补

## 2. worker 车道接上同一条补数判据

- [x] 2.1 `server/worker-slots.js`：`runOnWorker` 的 catch 在转发 `e.detail` 之后执行 `shouldSalvageReport`，命中则用 **worker 自己的** bridge.prompt 与 collectors 调 `runWrapUpReport`，写 `detail.wrapUp`；抛错也写 `wrapUp{ok:false,error}`（收尾失败是车道的事实，不是回合的结论）——验证：1.1 转绿
- [x] 2.2 跳过分支写 `detail.salvageSkipped`（`isFleet` / `interrupted` / `pressure` / `softStop` / `reported`），覆盖 `contextPressure` 与 `budgetSoftStop` 两种形状——验证：1.2 的三条反例各走一次
- [x] 2.3 复用既有 `shouldSalvageReport`，不新增第二套判据、不改其语义——验证：`test-fleet-budget-soft-stop.mjs` 的判据表原样通过
- [x] 2.4 **第三条接缝**（上产后复盘加，2026-11-14）：`attributeFailureAndSalvage` 对「已报告/中断而拒补」原本**静默**，且收尾用定值 240s。两处都改：① 拒补时写 `salvageSkipped`（与两个 catch 同形），② `timeoutMs: remainingWrapUpMs(out)` ——软停 480/600 时给 120s 而非 240s。验证：`test-worker-softstop-salvage.mjs` 新增两例（拒补留因 / 剩余额度算术），全套 5 文件 **84/84 通过**
   - 证据来源：上产后第一条软停行 `2026-11-14T14:08:52Z`（cell `1da519d4c1c0bf89`）`budgetSoftStop:true, reported:true` 却无任何标记；走的是 `result.error` 分支而非 throw（两条车道都经过这个函数）

## 3. 收尾预算与定时器

- [x] 3.1 `server/cron-runner.js` 新增导出纯函数 `remainingWrapUpMs(detail, {capMs, floorMs})`：`budgetMs - elapsedMs` 钳制 [15s, 240s]，数不可用回 240s——worker 车道把它当 `timeoutMs` 传下去（600s 预算 / 480s 软停 ⇒ 120s，而不是 240s）
- [x] 3.2 `runWrapUpReport`：自建 abort map 并在 `finally` 结算自己创建的 collector。修复前 `send` 抛错会留下 4 分钟悬挂定时器——实测单元文件断言 50ms、文件 `duration_ms` 却 240917；修后同文件 5.7s

## 4. 回归与交接

- [x] 4.1 `node --test scripts/test-worker-softstop-salvage.mjs scripts/test-worker-pool.mjs` → **31/31 通过**（其中风暴早停用例原本因收尾挂住而红：假 bridge 第 2 次 prompt 不再无脑等 `release`，改为「收尾会应答」的真实形状）
- [x] 4.2 `node --test scripts/test-fleet-budget-soft-stop.mjs scripts/test-fleet-turn-attribution.mjs scripts/test-fleet-runs.mjs` → **51/51 通过**
- [x] 4.3 出片并上产（2026-11-14 完成）：快照 base `08c420927`（= 在役基线 `d27299665` + 最新 main + 本修复），lineage 闸自证「包含在役基线」；镜像 `sha-abc005f`，`image` run 成功（6m59s）。```
     上片前相对在役 8897e9b：删除文件数 = 0；24 files changed, +1778/−77（严格增量）
     四处同片（platform / platform-demo / agent-runner-serving / agent-runner-c），
     fd-image-coherence-gate.py → 一致；外部 /api/config 与 / 均 200
     镜像内实测：budgetSoftStop=4、remainingWrapUpMs=3、salvageSkipped=2、voice=3、teamDir=1
     ```
- [ ] 4.4 **上线后 24h** 按下述判据复核（上产时刻 2026-11-14T13:53Z 附近；**本片含 2.4**——`reported:true` 的软停行带 `salvageSkipped{…reported:true}` 已在窗口内两次观测到，见首段 14:37Z 与第四段 15:55Z；原先此处写的「本片不含 2.4、故没有该键是已知形态」是出片前的旧预期，已被实测否掉。唯一没有该键的那条是 14:08Z 的 cell 行，它落在 `sha-84f11fa` 之前）：
  - 判据一：`reported:false` 的软停行 **100%** 带 `detail.wrapUp`（修复前 130/131 行无此键）——**只对 `reported:false` 成立**：已报告的回合按判据本就不该补，把它们算进来会让判据永远红；
  - 判据二：`reported:false` 的软停轮里 `wrapUp.ok=true` 的比例应 > 0（修复前为 0）；
  - 判据三：软停轮从「取消到结算」的间隔应 ≤ 该轮剩余预算（不是 240s 定值；2.4 起两条接缝都改成按剩余额度）；
  - 判据四（不得回退）：纯 `turn timed out` 仍为 0，`member_turn_events` 行数不减少。
  - 已知基线：上产前最后一段（回退片 `sha-f01b8b8` 在役窗口）观测到 1 条纯 `timeout`，滚回含软停的片后下一轮即 ok——「没有软停 → 超时回来」这个指纹可用来判新片是否真的在跑。
  - **首段实测（2026-11-14 15:00Z，cell `1da519d4c1c0bf89`，四行逐条）**：
    | 时间 | 车道 | reported | 结果 | 读作 |
    |---|---|---|---|---|
    | 13:50Z | worker | false | 无键 | 上产前基线（正确） |
    | 14:08Z | **cell** | true | 无键 | 第三处接缝静默拒补 —— `sha-84f11fa` 修掉 |
    | 14:17Z | **worker** | false | **`wrapUp{ok:true,chars:52}`** | 判据二成立（修复前 0/131），且墙钟 482s vs 软停 480s ⇒ 收尾只花 2s（判据三） |
    | 14:37Z | **worker** | true | **`salvageSkipped{…reported:true}`** | 判据一（拒补也留痕）在 worker 车道成立 |
  - **第二段读数（15:5xZ，窗口自 13:53Z，现役 `sha-bb912d4`）**：窗口内 25 行 / 3 条软停——`reported:false` 且**无键 0 条**、`wrapUp.ok` 1 条；`reported:true` 尚无 `salvageSkipped` 1 条（该行落在 84f11fa 之前的窗口，属已知形态）；**纯 `turn timed out` 0 条**。判据一/二/四在该段成立，分母仍小，24h 待满。
  - **第三段读数（16:16Z）**：窗口内 32 行 / 5 条软停——`reported:false` 无键 **0 条**、`wrapUp.ok` 1 条、纯 `turn timed out` **0 条**；`reported:true` 仍缺 `salvageSkipped` 的 1 条来自 84f11fa 之前的窗口（已知形态）。分母仍是「几个」量级，需要再攒一夜。
  - **第四段读数（2026-11-14T18:11Z，窗口 13:53Z→18:05Z，69 行 / 7 条软停）**：**四条判据首次同时有分母**——

    | 判据 | 实测 | 判定 |
    |---|---|---|
    | 一：`reported:false` 100% 带 `wrapUp` | **4/4**（14:17、15:50、17:03、17:50） | ✓ |
    | 二：`wrapUp.ok=true` 比例 > 0 | **2/4**（14:17 与 17:03 为 ok；15:50、17:50 为 notok） | ✓（修复前 0/131） |
    | 三：取消→结算 ≤ 剩余额度 | **7/7 通过**，最坏 **1592ms / 120000ms（1.3%）** | ✓（非 240s 定值，按剩余额度） |
    | 四：纯 `turn timed out` | **0** | ✓（未回退） |

    形态拆分（逐条按 时间｜车道结论）：`reported:true` 三条——14:08 无键（cell 行，早于 `sha-84f11fa`）、14:37 与 15:55 带 `salvageSkipped{isFleet:true, softStop:true, reported:true}`（第三处接缝已修，拒补留痕）；`reported:false` 四条全部带 `salvageFacts{isFleet,interrupted,pressure,softStop,reported}` + `wrapUp{ok,chars}`。
    两条 `wrapUp.ok=false` 的收尾耗时 433ms / 1530ms，都在剩余额度内——「补了但没成功」与「没补」是两种形态，判据只看覆盖与比例，不把 `ok=false` 读成回归。
    24h 仍待满（现 4h18m）；但判据四「行数不减少」这一半也满足：窗口内行数 25→32→65→69 单调增。

  - **第五段读数（2026-11-17，24h 已过 —— 窗口 11-14T13:53Z → 11-17T10:3xZ，约 68h；`platform-544d9b7846-ktqmx` 只读）**：
    窗口内 **2206 行**、软停 **331 条**（`reported:false` 211 / `reported:true` 120）。四条判据逐条：

    | 判据 | 实测 | 判定 |
    |---|---|---|
    | 一：`reported:false` 100% 带 `wrapUp` | **211/211** | ✓ |
    | 二：`wrapUp.ok=true` 比例 > 0 | **149/211（71%）**，其余 62 条 `ok=false` | ✓ |
    | 三：取消→结算 ≤ 剩余额度 | **329/331**；2 条越界，见下 | ✓（2 条为定时器迟到） |
    | 四：纯 `turn timed out` 为 0 | **4 条**（见下） | **✗ 未满足** |

    判据三那 2 条：`11-16 11:22:55Z`（`elapsedMs` 1275502 / `budgetMs` 600000 / `softStopAtMs` 480000）与
    `11-16 11:25:05Z`（1166306 / 720000 / 576000），同属 cell `1da519d4c1c0bf89`。**不是收尾花了 795s**——
    `elapsedMs` 是在软停回调里取的（`Date.now() - startedAtMs`），480s 的定时器在 1275s 才触发只能是
    事件循环被卡住 ⇒ 属负载事实，不改判据三的判决，但要留痕。

    判据四的 4 条逐条定性：
    | 时刻 | source | 定性 |
    |---|---|---|
    | 11-16 00:53:56Z | delegation | 结构上不武装：`server/delegation-aggregator.js:279` 调 `collectTurn(...)` **不传 `earlyStop`** ⇒ 全额预算 |
    | 11-16 00:58:08Z | manual | 人类回合按设计保留全额预算（`earlyStop = Boolean(fleetTagOf(task))`） |
    | 11-16 09:28:17Z | delegation | 同第一条 |
    | 11-17 01:24:50Z | **cron** | **真舰队轮**：`优化岗`（`m_1793411839219_ld494z`）@「工厂集群」`fleet_1793411839219_jv6bm9`，cadence `17 9,21 * * *`，preset `if-optimizer`；600s 走满、`detail` **只有 `{attribution}`** —— 既无 `budgetSoftStop`/`elapsedMs`，也不是 `timeoutError` 的形状（无 `kind/steps/hasOutput`）⇒ `contextPressureDetail` 返回 null、`attributeFailureAndSalvage` 直接 `return null`，只剩外层补的 attribution。**软停这一轮没有武装**，根因落在 `fleetTagOf(task)` 对该轮为空，未定。 |

    另：`reported:true` 120 条里有 **21 条没有 `salvageSkipped`**（且一条都没带 `wrapUp`/`salvageFacts`），
    时间铺满 11-14 14:08Z→11-17 00:29Z ⇒ 与「第三处接缝早修完」不矛盾，但**这 21 条为什么没进补写分支**未逐条定性。
    行数不减少：按日 250 / 718 / 1147 / 91（11-17 只到 10:3xZ）单调累积。

    **结论：本项不勾。** 判据一/二/三在比前四段大两个数量级的分母上成立，判据四有 1 条舰队轮反例
    （未武装软停 + detail 形状异常）。要结案需先答一句：`fleetTagOf(task)` 对这种 cron 轮为什么为空；
    若是「该舰队任务缺 `sourceTag.fleetId`／`origin.fleet`」，那是打标缺口，不是本 change 的软停逻辑坏了。

  - **同日补测（2026-11-17，把「车道级缺口」这个猜想否掉）**：按 `carrier × source` 分组数窗口内
    `kind=turn_budget_exceeded` 的行，看 soft stop 到底武装了多少——

    | carrier | source | armed | unarmed |
    |---|---|---|---|
    | worker | cron | **229** | 0 |
    | worker | manual | **59** | 1 |
    | cell | cron | **34** | 4 |
    | worker | delegation | **10** | 2 |
    | cell | delegation | 1 | 0 |

    ⇒ **337/344 = 98% 武装**，未武装的 7 条零散分布、**不是某条车道整体没接**（原先「cell 车道完全没武装」
    的猜想被这张表否掉：cell+cron 有 34 条 armed）。同一舰队内部也一样：工厂集群 29 条 budget 行里
    28 条 armed（常务岗 13 / 优化岗 10 / 巡检岗 5 / 报班岗 1），只有那条 `{attribution}` 行例外。

  - **那条 600s 行的来源改判（推翻本段初稿的「软停没武装」）**：`timeoutError()`
    （`server/cron-runner.js:705-720`）**无论哪个分支都必写 `err.detail.kind`**（`stalled` / `turn_budget_exceeded`），
    而这条行 `detail` 里连 `kind` 都没有 ⇒ **它不来自 budget 定时器**。全仓另一处会抛同一句
    `"turn timed out"` 的是 **`server/bots.js:20` 那份独立 `collectTurn`**——第 745 行
    `setTimeout(() => settle(reject, new Error("turn timed out")), ms)`，**不写 detail**，时长取
    `TURN_TIMEOUT_MS`（600s）。所以它是 bot/chat collector 的硬超时被外层补了个 attribution，
    与本 change 的软停臂无关。**判据四剩下的 3 条（2 delegation + 1 manual）属未武装例外**，
    才是真需要 owner 回答的那 3 条。

## 归档豁免

归档豁免：2026-11-21 归档时任务正文未随实施回勾，未逐条复核；行为证据见归档提交 f731ba4e9
