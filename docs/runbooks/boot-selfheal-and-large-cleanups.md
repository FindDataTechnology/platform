# 大清理提交与启动自愈 seam（防复发）

## 症状

平台启动后，某些「有节奏声明」的舰队岗位长期没有回合：读面显示节奏正常、库里岗位行也在，就是没有任何作业产出。`agent-fleet-core` 里两种形态：

1. 岗位在停机期间带外创建或写入，`catalog.onChange` 没被触发 → 永远没有物化作业；
2. 进程重启把 `running` 改成 `interrupted` 的执行没写回合事件 → 驾驶舱/健康聚合看不见这一真实回合（日频岗位一次滚动 = 丢一整天）。

## 根因：大清理会顺手删掉「调用」，函数级测试接不住

2026-11-17 的 `44d551270`（`feat(first-run): 新人第一屏就能造出自己的团队`）是一次 `server.js` 大清理，删了 373 行（i18n 搬迁 + 首屏改造），其中夹带整段删除 `bootReconcileFleets` 与 `sweepInterruptedTurnEvents` 的启动调用；`+` 行里两者零命中，既没搬去 `onboarding.js` 也没进别的文件。`server/fleet-boot-reconcile.js` 与函数本体仍在，`scripts/test-fleet-boot-reconcile.mjs` 等直接 `import` 模块、直接调函数，所以测试一直绿——绿的是一条已经没人调用的函数。

2026-12-01 的 `d202c3daa`（`fix(office): SheetReadonly 的 parseRef 修 noUncheckedIndexedAccess`）同样是一次跨几十个文件的大范围清理；它的 `server.js` 没有任何改动，也没有把上述两条启动调用带回来——此后 `gitee/main:server.js` 对两者仍是零命中，函数级测试继续绿。两次教训相同：**无关的大提交顺手删 boot seam 不会被函数级测试发现**，必须审「调用」。

## 兜住的闸

- CI workflow `.github/workflows/ci.yml` 的 `Boot self-heals wired` 步骤跑 `node scripts/check-boot-selfheals-wired.mjs`：断言启动入口 import + 调用 `runBootSelfHeals`，并断言 `server/boot-selfheals.js` import + 调用 `bootReconcileFleets` / `sweepInterruptedTurnEvents`。删掉任一处调用即红。
- 行为侧：`scripts/test-fleet-boot-reconcile.mjs`、`scripts/test-cron-interruption-turn-event.mjs` 只证明函数可用，**不算启动路径证据**；上线后的启动日志（`[fleets] boot reconcile: …`、`[cron] recorded … interrupted … turn event(s) at boot`）才是调用证据。

## 大清理/重构提交的自查（改 `server.js` 或启动入口时必做）

```bash
git -C paas grep -n 'runBootSelfHeals\|bootReconcileFleets\|sweepInterruptedTurnEvents' gitee/main -- server.js server/boot-selfheals.js
git -C paas diff <base> -- server.js | grep -E '^[+-].*(runBootSelfHeals|bootReconcileFleets|sweepInterruptedTurnEvents)'
node paas/scripts/check-boot-selfheals-wired.mjs
```

任何 `-` 行删掉调用而没有对应 `+` 行重建（或改走聚合模块）都按回归处理；不要因为模块与测试还在就认为安全。判据来源：`rewire-fleet-boot-reconcile`（根仓 `finddata/openspec` 提案 + 本仓 `agent-fleet-core` / `agent-fleet-runs` delta）。
