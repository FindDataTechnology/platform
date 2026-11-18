# Tasks

## 1. 取证（先量线上，再改码）

- [x] 1.1 跑 `scripts/check_platform_cron_health.py`：7 个 cell / 1904 条 job，「命中 21 条」，
      其中 `budget-soft-stop` **8 条**（其余：turn-timeout 5、connection 2、unknown 2、
      search-relay 1、upstream-5xx 1、runtime-restart 1）。
- [x] 1.2 进 pod 读这三个软停任务的 `history` 末行：keys 只有
      `kind,time,duration,state,success,attempt,error` —— 代码里的 `budgetSoftStop`
      标记**不在盘上**，与真失败逐字同形。
- [x] 1.3 顺带核对「周期豁免」是否已在役：pod 内 `grep -c isAgeExemptQueued /app/task-engine.js` → 4
      ⇒ `fix-stale-drop-respects-period` 已上产，那 2 条周频的 `queue staleness` 是 11-09 的历史残留，
      真正的验证点是下次触发（约 11-16）。
- [x] 1.4 出片前兼容性：线上 1904 条里 tool 目标 6 条（prompt 全部合法）、带上限的单次任务 0、
      双形态 0、坏 tz 1 ⇒ 上一批四条校验**挡不到任何一条存量记录**。

## 2. 实现

- [x] 2.1 `task-engine.js` catch：把 `err.earlyStop` 与 `err.detail.budgetSoftStop` 转发给
      `finishExecution`（修前只转发 message 与 interrupted，`err.detail` 在这一行消失）。
- [x] 2.2 `finishExecution`：软停轮次的 history 行写 `softStop: true`，与既有
      `skippedReason: "budget_exhausted"` 同一写法。状态口径不变（仍 `failed`）。

## 3. 单测（红 + 绿成对）

- [x] 3.1 新增 `scripts/test-cron-softstop-outcome.mjs`，四臂：
      ① 软停必须带标记（**回归守卫**，撤掉 2.2 转红）；② 普通失败不带；③ 标记必须**落盘**
      （撤掉 2.1 转红：只转发 message 时 detail 丢失）；④ 成功轮不带。
- [x] 3.2 红证（已实测，修前）：①③ 红、②④ 绿（2 过 2 败）。
- [x] 3.3 绿证（已实测，修后）：**4/4**；`test-cron-*` 全量 **83 条** 0 失败。
- [x] 3.4 落盘判据的正则要容忍缩进（`"softStop": true`）：写死无空格会把「键在且为真」
      误判成「没写」——第一版就是这么假红的。

## 4. 收口

- [x] 4.1 `openspec validate fix-softstop-outcome-marker --strict` 通过。
- [x] 4.2 归档并核对 `Totals`：实测 **`Totals: + 1, ~ 0, - 0, → 0`**。
      ⚠ 我在归档前预写的是 `→ 1`，**这是错的**：第四列记的是「重命名/迁移的 requirement 数」，
      不是累计总数（累计体现在 `+1` 之后再数正文：15 → 16）。教训与 AGENTS 那条同族——
      **别预测 `Totals`，归档后照抄打印值**，并把预写值一并留在这里，便于下次不再重犯。
- [x] 4.3 归档后核对正文：新 requirement 在正文里、**5 个 scenario 全在**、
      `cron-module` 的 requirement 数 15 → **16**（`grep -c "^### Requirement"` 实测 16）。
- [x] 4.4 `openspec validate cron-module --type spec --strict`（本变更触碰的能力）→ **valid**。
- [ ] 4.5 配套（**另一个仓，本变更不做**）：`check_platform_cron_health.py` 可以据此把
      `softStop: true` 的行从「连续失败」里分出来单列一档；它的正本在
      `fd-infra-deploy/tools/`，而那个仓当刻有别的会话在提交，故留待那个窗口。
- [ ] 4.6 测试卫生遗留：其余 `test-cron-*.mjs` 仍是「静态 import engine + 之后才设
      `CRON_STORAGE_PATH`」⇒ 落点是 CWD 下的 `cron-store/jobs.json`（gitignore 内）并与
      彼此共用同一份 store（「Loaded N task(s)」逐条上涨）。本变更只把**新增**用例改成
      先设 env 再动态 import，既有用例未动（改动会影响各自计数预期），留待单独处理。

归档豁免：2026-11-19 4.5 明确写着「另一个仓，本变更不做」（正本在 fd-infra-deploy/tools/，当时有别的会话在提交）；4.6 是测试卫生遗留，与本变更的判据无关。
