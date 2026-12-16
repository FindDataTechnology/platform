# 2.1 review — add-image-gate-for-change-pipeline（round 6, wave backlog-1797391774638-7mjdkb）

- 审核基线: `bc73d7406`（drive/add-image-gate）；HEAD `620c3f9bd` + 工作树未提交/未跟踪改动。
- 审核范围: `git diff bc73d7406..HEAD --stat` → 仅 notes/ + `scripts/lib/image-gate.mjs`(+34) +
  `scripts/test-image-gate.mjs`(+32) + `server/tide-image-gate-prompt.test.js`(+16)；
  1.2 交付 `scripts/tide-image-gate.mjs`(730 行) / `scripts/test-tide-image-gate.mjs`(738 行) 仍 untracked。

## 判据（验收命令真跑）

```
node --test scripts/test-image-gate.mjs scripts/test-tide-image-gate.mjs \
  server/tide-image-gate-probe.test.js server/tide-image-gate-prompt.test.js
→ tests 107 / pass 107 / fail 0, rc=0
```

`notes/2026-12-13-review.md` 已含「判据」→ image-gate-reviewed / review-note-lands 两项
形式上满足；但逐条对拍 spec delta 后判 **BLOCK**（同 r4/r5 三项 must-fix 原样未修）：

## 打回理由（must-fix，真跑复现）

1. **B1 — shipped CLI 不配 wave ledger，request/record/status 真路径全断**（spec R2/R3/R6）
   - `scripts/tide-image-gate.mjs:725-730` 直接 `runCli`，全文件 `configureWaveLedgerDb` 命中 0；
     `lib/wave-ledger.js:93` 未配置即抛 `wave ledger used before configureWaveLedgerDb`。
   - 真跑（本轮实测）：
     - `node scripts/tide-image-gate.mjs status --digest <64hex>` → rc=1，同抛错；
     - `node scripts/tide-image-gate.mjs record --digest <64hex> --run 1` → rc=1，同抛错；
     - `request` 在 `tide-image-gate.mjs:468` 调 `imageGateRequestFor`，先于 push(:524) /
       dispatch(:525) / 写事件(:529) → 镜像面 relevant 的树永远点不着火；非镜像面在 :445
       提前 rc=0 恰好绕开台账——只有 gate 真正要判的那些树会死。
   - 台账实测：`drive.image_gate_requested` / `drive.image_gate_verdict` 各 0 行；gate 第五检查
     永远 unknown（fail-closed），机制在生产未闭环。
   - 测试为何没抓到：`scripts/test-tide-image-gate.mjs:684` 在测试进程内自配
     `configureWaveLedgerDb`，从未 spawn 真入口。修法：入口处 `configureWaveLedgerDb`
     （同 `scripts/tide.mjs:975` 口径）+ spawn 真入口 status 用例。

2. **B2 — 1.2 交付不在分支上**（验证链/交付）
   - `git ls-files scripts/tide-image-gate.mjs scripts/test-tide-image-gate.mjs` → 0 行；
     `git log --all --oneline -- <二文件>` → 空；`git cat-file -e HEAD:scripts/tide-image-gate.mjs`
     → fatal（not in HEAD）。
   - 交付分支 HEAD = `620c3f9bd`；`server/tide-task-card.js:387` 的 prompt 指向的 CLI 在交付树
     上不存在，worker 照 prompt 跑必 `Cannot find module`。
   - 验收命令含 untracked 文件且对缺文件空心：实测
     `node --test scripts/test-image-gate.mjs scripts/__nonexistent__.mjs` → rc=0。
   - 解除：把 1.2 两文件落进交付 commit（并核对 `git show --stat`），或调度岗改判据。

3. **B3 — 交错 record 违反「同 run 重复 record 幂等」Scenario**（spec R3 Scenario 3）
   - 守卫 `scripts/tide-image-gate.mjs:567-573` 只比对**最新** verdict 的 runId。
   - 复现（临时台账 + fake gh 真跑 runCli，跑完已删）：
     run1=success → run2=failure → 再 record run1 → verdict 事件
     `[[1,success],[2,failure],[1,success]]`，run1 双事件、latest 翻回 run1 success，
     掩盖 run2 的 failure。spec 要求「SHALL NOT 产生第二条同 sourceDigest 同 runId 的事件」。
   - 修法：按 (sourceDigest, runId) 查历史事件（非只查 latest），命中即 reused；补交错用例。

## 四约束

- 只改点名文件：工作树 = 1.2 白名单两文件 untracked + notes + `.facet-acp-sessions.json`（harness 态）；特性代码越界零。
- 未运行全量：只跑本卡四文件套件（107/107）+ 三条 B1/B3 真跑复现。
- 未合并 main：`bc73d7406..HEAD` 无 merge commit。
- 未 commit：代码文件全部未提交。

## 上轮对照

r4/r5 block 三项（B1 断台账 / B2 未交付 / B3 交错幂等）本轮全部原样存在，未修。
R1 纯函数、R4 gate 五检查接线、R5 卡片点火行均在已提交树内且有测试（绿）。