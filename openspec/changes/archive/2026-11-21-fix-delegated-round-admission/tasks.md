# Tasks — fix-delegated-round-admission

> 依据：`add-personal-staff-fleet` 3c.1 的四段实测（2026-11-12，cell `1da519d4c1c0bf89`）。
> 本 change **只改代码与测试，不出片、不改部署**；容量那一条留作待定项。

## 1. 委托轮按人触发登记

- [x] 1.1 `server/routes/delegation.js`：persona 与 a2a 两条创建路径都带 `humanPriority: true`，
      并写清理由（对话里有人要求了这一轮；不带该标记时，满负荷池里委托轮永远排在 cadence 之后，
      且 manual 不由年龄丢 ⇒ 表现为「已入队、永不执行、零报错」）。改动 9 行。
- [x] 1.2 测试：`POST /api/delegation/tasks` 建出的记录 `humanPriority === true`（两条路径各一条断言）；
      并断言其它字段不变（trigger=manual / status=manual / targetType=persona|a2a / preset 原样）。
      a2a 那条**是真跑出来的**，不是只在源码里数出现次数：测试把 `agents.json` 写进临时目录并 chdir，
      再 `catalog.initCatalog()` 让一条 `svc-a2a`（mode=a2a）真的进目录 —— 否则这条路只能靠猜。
- [x] 1.3 **证明能红**：删掉两处 `humanPriority: true`（备份 `/tmp/inj-deleg-1794479841.bak`，
      用 `cp` 还原，未用 `git checkout --`）→ `✖ persona 委托…`、`✖ a2a 委托…` 双双失败（3 通过 / 2 失败）；
      还原后 `git diff --stat` 回到 `9 insertions(+)`。

## 2. 池认领计入在链判定

- [x] 2.1 `task-engine.js` `queueHealth()`：在链集合增加一路「池已认领」（`slotDispatcherFn?.claims?.(id)`）。
      派发器缺失或 `claims` 抛错时按"未认领"处理——**探针可以保守报孤悬，不能反过来把真孤悬洗白**。
      未注册派发器时走 `typeof fn !== "function" → false`，行为与之前一致。改动 17 行 / 删 1 行。
- [x] 2.2 测试：池认领的排队任务 → 相对基线 `orphaned` 不增加、`degraded === false`
      （用 `healthNow()` 连读两次铺平两次评估的去抖，断言取**基线增量**所以不受同进程残留任务干扰）。
- [x] 2.3 测试（反向对照）：派发器"接单但 `claims` 不认"⇒ 既不在待取集合、也未被认领
      → `orphaned > base`、`degraded === true`。这条是"放宽没有把探针弄瞎"的唯一证据。
- [x] 2.4 测试：`setSlotDispatcher(null)` 后同一条离链任务重新计入孤悬（旧判定不变）。
- [x] 2.5 **证明能红**：把 `&& !claimedByPool(t.id)` 去掉（备份 `/tmp/inj-engine-1794479852.bak`）
      → `✖ 池已认领…不再计为孤悬`、`✖ 没有执行池时判定…` 双双失败（3 通过 / 2 失败）；
      还原后 `git diff --stat` 回到 `17 insertions(+), 1 deletion(-)`。

## 2.5. 入口折成运行期 roster id（第三个缺陷，2026-11-12 追补）

- [x] 2.6 `server/routes/delegation.js`：persona 目标经 `rosterPresetId()` 归一后再落库；
      自派判定与 facade 名单比对改在归一之后比较。理由（盘上原文）：`task_1794475327486_gg928n`
      的 `last.error` 是 `Unknown agent preset: user.preset-7`，而 `fleets.js` 的集群派发
      早就折过（`rosterPresetId(target.targetId)`）——所以同一天里 dash 形式的两条跑成功、
      点号形式的两条失败。改动累计 23 插入 / 3 删除（含 humanPriority）。
- [x] 2.7 测试：传 `user.preset-7` → 落库 `user-preset-7`；`currentPreset=user-preset-7` 时
      以点号形式自派 → 400 `already running under`。
- [x] 2.8 **证明能红**：把折点改成 `const targetPersona = persona;`
      （备份 `/tmp/inj-fold-1794481544.bak`）→ 恰好这两条失败（5 通过 / 2 失败），还原后回到 23/3。

## 3. 验证与收尾

- [x] 3.1 跑通：`node --test scripts/test-delegation-admission.mjs` → **7/7**（含点号折返两条）；
      回归 `test-agent-delegation-a2a` + `test-fair-queue-serial` + `test-cluster-tasks` → **35/35，零失败**。
- [x] 3.2 `openspec validate fix-delegated-round-admission --strict` → valid。
- [x] 3.3 **未出片即不生效**：线上仍是旧行为。2026-11-12 晚核实：线上 pod 是**别的会话**滚的
      `platform-57ccd48db-p9jb8`（`sha-240c595`，3 分钟前），在它的 `/app` 里
      `humanPriority` / `rosterPresetId`（delegation.js）与 `claimedByPool`（task-engine.js）**各为 0 处**，
      即本 change 未被别人以别的实现覆盖，仍是待发的独立改动。出片是另一次决定，本 change 不含。
- [x] 3.4 **口径修订（同日）**：先前把"排队 27–30 分钟后成功"写成"永不执行"，已按盘上证据改口
      （`add-personal-staff-fleet` 3c.1 ⑦）：`5ejt8v` 09:40:55→10:07:58、`81h3pi`→10:10:58，两条均 `done/success`。
      回执的真正问题是**没有落点**（发起会话没有"下一回合"），不是队列死了。

## 4. 待主人拍板（不在本 change 的代码范围）

- [ ] 4.1 容量：该 cell `TASK_WORKER_MAX` 2 → ≥3，**或** 放宽 `ops-facet-chief` / `ops-wx-agents` /
      `ops-wx-health` / `company-ceo` 四个 cadence 的周期。2 槽跑不过来是硬事实，
      只提优先级只是换谁挨饿
- [ ] 4.2 出片与滚动窗口（走 `paas-release` 流程），以及滚动后复验：
      一条真实委托轮在满负荷时能开工、`/api/ready` 不再因池内等待报 503

## 归档豁免

归档豁免：2026-11-21 4.1 容量是所有者裁决（TASK_WORKER_MAX 2 槽跑不过来是硬事实，改优先级只是换谁挨饿），非本单代码范围
归档豁免：2026-11-21 4.2 本单不含出片；代码两半均已在役镜像内（claimedByPool / rosterPresetId / humanPriority）
