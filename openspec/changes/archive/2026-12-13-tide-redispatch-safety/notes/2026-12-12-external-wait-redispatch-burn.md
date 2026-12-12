# 重派空转实证：已归档 change 的等外部事件卡被无限重派（12-12 协调岗事实输入）

## 现象

bel（tide-browser-evidence-live）在 15:17 steward round 2 真实完成 merge 并归档
（b45978427, archive/2026-12-12-tide-browser-evidence-live），merge 卡因 gate
`missing:["ci"]`（快照未切，CI 无该 commit 的 run）settle 回 `ready`。此后
steward-queue 每 ~2.5 分钟重派一次：15:19:59 / 15:22:46 / 15:25:43 / 15:28:38 四连
（b7 观测 + 本机 session_budget 行对账），每回合 40-60s 退出、零动作——**每小时净烧
20-24 个 doubao 30/h 里最稀缺的槽**。同时它按 legacy 伞卡形态重建了
`bl-tide-browser-evidence-live`（failed）——change 已归档时 plan 文件读不到，
runner 退回整条 change 一张卡的旧形态，多出一条噪音行。

## 判据缺口

重派决策不看「这张卡在等什么」：`ci: unknown`（等外部快照）、
`real_device`（等真机）、`review`（等另一个 lane）都是「条件未到」，
与「活还没干」不可区分。steward-queue（协调岗脚本）与
tide-run-backlog 的 offer 面都没有「冷却期 / 外部等待跳过」这一层。

## 候选修法（供提案岗取舍）

- A. **冷却期**（runner 面）：同 id 卡最近 `task.settled`（ready）在 X 分钟
  （建议 10-15）内 → 拒绝重派，写 `task.redispatch_cooldown` 事件。通用，
  不解释 gate 语义。
- B. **外部等待跳过**（gate 面）：最新 `task.gate` 的 missing 全部属于外部
  事件类（ci / real_device）→ 卡留在 offered 但不派，等 CI reader / 真机轮
  的 regate 来翻转。语义精确，但要维护「外部类」清单。
- C. **归档即证据**（幂等面）：merge 卡的 `task_ledger` 行在 change 归档后
  由 reconcile 直判 done（归档是 merge 已落的既成事实），ci 绿后 regate 只是
  补审计——这会把「等快照」整个消灭在 merge 卡上（本 case 的正解形态）。
- 建议 A+B 都做（止血 + 语义），C 作为 reconcile 面的 op 走
  tide-admit-review-cross-wave 的 later 章节。

## 判据建议

造一张 ready merge 卡 + 归档目录已存在 → 断言（A）10 分钟内第二派发被拒且
落 cooldown 事件；（B）missing 只含 ci 时 offer 不产生 claim。负例：
missing 含 acceptance fail → 照派（那是真活）。

## 实测时间线（可复跑）

```
sqlite3 ~/.facet/tide.db "SELECT id,kind,datetime(at/1000,'unixepoch','localtime')
  FROM task_events WHERE task_id='bl-tide-browser-evidence-live--merge'
  AND at > strftime('%s','now','-25 minutes')*1000"
```

## 补记（16:25，b7 要求的两半依赖链）

F34（探针跳过 ci-only-pending）与 F36（环境级死亡重试+interrupted 落点）是同一链
的两半，验收必须组合验（单独验 F36 会得出「已修复」的错误结论——bel 当时正是先
过 F36 的半步（interrupted→ready），再被探针按 F34 修掉的那半打成 failed）：

- 路径 1（F36 半）：ACP exit 4 → 重试 2 次耗尽 → settle reason=interrupted →
  `roleProductGateOf` 在 `reason !== "ok"` 处早退，探针不判。✓
- 路径 2（F34 半）：回合正常收敛（reason=ok）但 gate 只缺 ci → runner 在探针前查
  ciOnlyGatePendingOf.pending → 跳过探针，卡留 ready 交 CI reader。✓
- 负例：reason=ok 且产物真缺（headSha==baseSha）→ 探针仍 refused。✓（豁免不扩大）

组合判据三条已落 /tmp/test-f34-f36-chain.mjs（3/3 pass）。
