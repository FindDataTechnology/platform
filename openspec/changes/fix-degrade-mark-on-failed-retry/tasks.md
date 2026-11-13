# Tasks — fix-degrade-mark-on-failed-retry

## 1. 先红

- [ ] 1.1 `scripts/test-fleet-turn-attribution.mjs` 增一例：gate 命中、切换成功、重试**仍败**且原本无 `detail` ⇒ 断言 `detail.degradedTo` 与 `detail.retryReason` 存在。**先跑一遍确认现在红**（现有实现拿不到），把红输出贴进本任务注记
- [ ] 1.2 同文件补一例：重试**成功**且原本已有 `detail` ⇒ 断言原有键未被覆盖（防修 1.1 时改成整体赋值）

## 2. 改盖章分支

- [ ] 2.1 `server/cron-runner.js`：把 `if (result.ok && !result.detail) … else if (result.detail) …` 改成无条件合并——`result.detail = { ...(result.detail ?? {}), ...stamp }`
- [ ] 2.2 复核不变量：`status`、`errorKind`、`usage`、`error` 均不因这次合并改变；`modelRectified` 那条分支保持「仅成功盖章」原样（spec 明文如此，勿顺手扩大）

## 3. 证据链

- [ ] 3.1 `tools/fd-verify-platform-image` 的 C5/C6 断言已钉 `shouldRetryZeroOutput` / `zero_output`；出片前额外手核镜像内那条合并写法（`grep -c 'result.detail ?? {}' /app/server/cron-runner.js` = 1）——**门的存证与徽记的存证是两件事，别拿前者代替后者**
- [ ] 3.2 上产后判据：等出现 429/502 类零产出失败后，`detail LIKE '%retryReason%'` 应首次出现非零；在此之前该查询为 0 **不能**当作「没重试过」
- [ ] 3.3 别用 pod 日志验证：平台 `[fleets]` 日志不落 stdout（10h/12148 行实测 0 条），只以台账 `detail` 为准
