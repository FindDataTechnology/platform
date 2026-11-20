## 1. 先证伪（红）

- [x] 1.1 `scripts/test-cron-softstop-outcome.mjs` 加用例 ⑤：把**工人车道的结算形状**（`{ ok:false, error, interrupted, detail:{ budgetSoftStop:true, wrapUp:{ok:true,chars:137} } }`，**正常返回**、不 throw）灌进执行缝，断言行上带 `softStop` 与 `wrapUp`，且落盘后的 store 里仍然在——在未改动实现上**必须失败**
  - 红证实测：只把 `turnDetail?.budgetSoftStop` 那一半去掉，⑤ 转红、其余五例不受影响（`ℹ pass 5 / ℹ fail 1`）
- [x] 1.2 同文件加用例 ⑥（对照）：工人车道的普通失败既不标 `softStop` 也不标 `contextPressure`，但 `salvageSkipped` 要留痕
- [x] 1.3 `scripts/test-cron-overflow-rotation.mjs` 加用例 ⑥：工人车道 `detail.overflow` 必须置 `rotateNextSession`；⑦（对照）：只有 `detail.contextPressure` 时不置位
  - 红证实测：去掉 `turnDetail?.overflow` 那一半，⑥ 转红、其余六例全绿（`ℹ pass 6 / ℹ fail 1`）

## 2. 实现

- [x] 2.1 `task-engine.js` `finishExecution`：新增 `turnDetail = result?.detail ?? null`，三个结论（`softStopped` / `pressured` / `overflowed`）各读**两层**；`overflowed` 仍保留文案回退
  - 注释就地写明两条接缝的形状差异与「扁平 `contextOverflow` ↔ 嵌套 `detail.overflow`」这一行改名差异
- [x] 2.2 记录行改用 `softStopped` / `pressured`（原为顶层 truthy 判断，收紧为 `=== true`）
- [x] 2.3 记录行补 `wrapUp`（`ok` / `chars` / 失败时 `error` 截 200 字）与 `salvageSkipped`（五个布尔）；只存结论不存正文（正文在 `text` 里，已截 2000 字）
- [x] 2.4 `server/worker-slots.js` / `server/cron-runner.js` **不改**：结论本来就算出来了，缺的是出口

## 3. 回归

- [x] 3.1 `node scripts/test-cron-softstop-outcome.mjs` → **6/6**；`node scripts/test-cron-overflow-rotation.mjs` → **7/7**
- [x] 3.2 全部 `scripts/test-cron-*.mjs` → **12/12**；`test-task-engine*.mjs` → **2/2**
- [x] 3.3 车道侧（结论的生产者）：`test-fleet-budget-soft-stop` **8/8**、`test-fleet-turn-attribution` **17/17**、`test-worker-softstop-salvage` **5/5**、`test-worker-pool` **31/31**
- [x] 3.4 提交 `b6d820aa4`，已推 `gitee` 与 `origin`（同一远端双名，`ls-remote` 双双核实）

## 4. 上线与复核（未完成）

- [ ] 4.1 出片：**本变更不自行出片**，等切片会话的下一次出片同批带上（分支 `fix/cron-tz-and-maxruns-on-served-base`，谱系已核对包含在役基线 `e8ac69c50`）
  - 2026-11-15 补：**在役镜像已滚到 `sha-f6ca3a2`（`BUILD-INFO.baseCommit = 89716e54`，构建 2026-11-14T23:52:49Z），不含本变更**——那条线的 `task-engine.js` 里 `turnDetail` 出现 **0 次**，`salvageSkipped`/`wrapUp` 一处也没有。所以 4.2 的复核不是「等时间」，是**等一次真的带上本变更的出片**。
  - 最小候选已备好并推上 `gitee`：**`fix/stop-verdict-on-served-base-89716e54`**（tip `43caa7bab`，基于在役 `baseCommit` 89716e54）。
    它搬的是**三笔**，不是一笔——b6d820aa4 依赖前两笔，只搬最后一笔时 `test-cron-softstop-outcome` 的 ①③ 会红（catch 里没摊平 `err.detail`）：
    1. `b1d8c3622` ← 68f49197a：catch 转发 `earlyStop` / `detail.budgetSoftStop`，`finishExecution` 写 `softStop`
    2. `7dd7e931d` ← 1b7ef0211：catch 转发 `detail.overflow` / `detail.contextPressure`
    3. `984f9b041` ← b6d820aa4：`finishExecution` 补读两层（顶层 + 嵌套 detail）+ `wrapUp`/`salvageSkipped` 落行
    4. `43caa7bab`：顺手带上同族测试卫生（`test-cron-tz-validation.mjs` 静态 import 早于 env 赋值 ⇒ 在役基线上跑完会把 store 写进工作树 `cron-store/jobs.json`，实测 3939 B / `prompt:"tz-ok"`）
  - 在役基线上的验收读数：14 个 cron/task-engine 用例 **全 rc=0**（softstop-outcome 6/6、overflow-rotation 7/7、task-engine 36/36、context-overflow-attribution 18/18、其余 9 个），跑完 `cron-store/` **不存在**。
  - **2026-11-15 二补：两条装配线都不含本变更，各备了一份以那条线为基的候选。** 直接量 `git show gitee/<branch>:task-engine.js | grep -c turnDetail`（**`${b}` 要带花括号**——`"gitee/$b:task-engine.js"` 在 zsh 里会被当 `:t` 修饰符吃掉，得到 `gitee/runner-fleet-gateway-doorask-engine.js` 而静默报 0）：
    | 分支 | tip | turnDetail | 已有本变更的哪几笔 |
    |---|---|---|---|
    | `fix/runner-fleet-gateway-door` | `583ca8a27` | **0** | 1、2 **已有**，缺 3 |
    | `roll/unattended-ask-20261115` | `b8ebb924a` | **0** | 一笔都没有（只领先出片基线 3 笔） |
    | `main` | 变动中 | 15 | 全部（我的分支已合） |
    ⇒「合进 main 就上线」在这里**是错的**：main 有、两条装配线都没有。
  - 候选二（**推荐给 `roll/unattended-ask-20261115`**，只领先出片基线 3 笔，合并零冲突）：**`fix/stop-verdict-on-roll-20261115`**（tip `a93baa6e9`）；合并 `43caa7bab` 后 4 文件 +410/−3、零冲突，14 个用例全绿。**11-15 晚追加 `e72a345e4`**（arm 静默停摆修复，见下）。
  - 候选三（给 `fix/runner-fleet-gateway-door`，那条线已经有前两笔，所以只 pick 最后一笔）：**`fix/stop-verdict-on-door-583ca8a`**（tip `3874edcc1`）= `b6d820aa4` 一笔 + `089f7feb1` 一笔（那条线**三个** polluting 测试全在：实测 `maxruns` / `update-shape` / `tz-validation` 各自会写 `cron-store/jobs.json`，内容分别是 `cap-cron`/`no-cap`/`cap-3` 与 `tz-ok`）。验收：`cron-store/` **absent**、158 条断言全过；`test-fleet-budget-soft-stop` 在并行跑全套时会偶发红（断言墙钟「settled at 789ms of 400ms」），单独跑两次 8/8 —— 属负载敏感，不是本变更。**11-15 晚追加 `b340e7a19`**（arm 静默停摆修复，见下）。
  - **11-15 晚追加（两条候选都带上了）**：arm 静默停摆修复 `407cbc5d6`（OpenSpec 独立成卷 `fix-cron-arm-silent-stall`，cron-module +1）。机制：`cronParser.parseExpression` 对坏 tz **不抛**（只 `.next()` 才炸），而 `node-schedule.scheduleJob({rule, tz:"Shanghai"})` **也不抛**——返回 `false`、`nextInvocation()` 为 null ⇒ `scheduleJob` 的 catch 不走，任务停在 `"scheduled"`、arm「成功」却永不触发；写路径的 Intl 闸只拦新写入，**存量坏值每次重启被静默吞掉**（u4ar00 就是这么停了 7 天）。修法：arm 无下一次触发 ⇒ 抛错点名 tz → `status:"error"` 落盘；catch 中 `task.job=null`。两候选上各自 4/4 + 核心回归全绿。
- [ ] 4.2 上线后复核（判据，读数写进本节）：
  - 判据一：此后新产生的软停行，`cron-store/jobs.json` 的 `history[]` 里 **100%** 带 `softStop: true`（修复前该字段只在抛错路径出现）
  - 判据二：`softStop: true` 的行里，带 `wrapUp` 或 `salvageSkipped` 任一的比例 **100%**（修复前两者皆无）
  - 判据三：工人车道的溢出轮之后，下一轮的 `sessionRotated` 为真（说明 `rotateNextSession` 真的置位了）
  - 判据四（不得回退）：`history[]` 行数与既有字段形状不变；`softStop` 缺席的普通失败行不受影响
  - **读法**：只看内存记录不算——线上读的是 `jobs.json`。四条的读数都必须从落盘文件里取。

## 归档豁免

归档豁免：2026-11-21 4.1/4.2 的线上读数取自归档分支副本（d86ddc086，sha-c8af0e8，rows_since_rollout=63）；判据三「机会未出现」已留痕。main 副本的这两行是旧快照
