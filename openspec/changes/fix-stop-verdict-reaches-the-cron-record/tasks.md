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
- [ ] 4.2 上线后复核（判据，读数写进本节）：
  - 判据一：此后新产生的软停行，`cron-store/jobs.json` 的 `history[]` 里 **100%** 带 `softStop: true`（修复前该字段只在抛错路径出现）
  - 判据二：`softStop: true` 的行里，带 `wrapUp` 或 `salvageSkipped` 任一的比例 **100%**（修复前两者皆无）
  - 判据三：工人车道的溢出轮之后，下一轮的 `sessionRotated` 为真（说明 `rotateNextSession` 真的置位了）
  - 判据四（不得回退）：`history[]` 行数与既有字段形状不变；`softStop` 缺席的普通失败行不受影响
  - **读法**：只看内存记录不算——线上读的是 `jobs.json`。四条的读数都必须从落盘文件里取。
