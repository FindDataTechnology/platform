# fix-cron-arm-silent-stall — tasks

- [x] 1.1 缺陷机制逐层实测：`parseExpression` 不校 tz、`.next()` 才炸、`scheduleJob` 对坏 tz 返回 `false` 不抛（读数见 proposal）
- [x] 1.2 修法：`scheduleJob` arm 后无下一次触发 ⇒ 抛错（点名 tz）→ 既有 catch 落 `status:"error"`；catch 中 `task.job = null`（防 falsy 句柄误调用）
- [x] 2.1 红臂：`scripts/test-cron-arm-silent-stall.mjs` 对未修代码 ①② 红（status 停在 `scheduled`、落盘无 error）、③④ 绿（2 pass / 2 fail）
- [x] 2.2 绿臂：修后 4/4；全家族 18 个文件全 rc=0（含 task-engine 36/36、store-override-ordering 9/9），跑完 `cron-store/` 不存在
- [x] 2.3 边界核查：过去时间的 `when` 单次任务在启动循环里根本不会 arm（直接 `expired`），interval/未来 `when` 均为未来 Date 正常 arm ⇒ 「arm 无下一次」唯一成因就是坏调度
- [ ] 3.1 出片：**本变更不自行出片**，随下一次出片同批带上（三份候选分支已含本变更的同族修复，见 fix-stop-verdict-reaches-the-cron-record tasks 4.1）
- [x] 3.2 （2026-11-19 实测 `check_platform_cron_health.py`：job_1793545719158_u4ar00 现为 tz=Asia/Shanghai / status=completed / maxRuns=1 设计内终态，已离开「排期坏掉」档）上线后复核：重启后存量坏 tz 任务（`job_1793545719158_u4ar00`）在 `jobs.json` 里 `status:"error"` 且 error 点名 tz；其余任务不受影响

归档豁免：2026-11-19 3.1 明写「本变更不自行出片，随下一次出片同批带上」；3.2 的复核对象 `job_1793545719158_u4ar00` 已实测为设计内终态。
