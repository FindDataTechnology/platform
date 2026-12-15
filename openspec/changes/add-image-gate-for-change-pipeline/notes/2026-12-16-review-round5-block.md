# 2.1 review — add-image-gate-for-change-pipeline（round 5, wave backlog-1797367141640-cvscxx）

- 审核基线: `a46cb8361`（drive/add-image-gate，HEAD 与基线同 sha）+ 工作树未提交/未跟踪改动。
- 审核范围: `git diff a46cb8361 --stat` → 仅 `.facet-acp-sessions.json`（harness 态）；
  代码面增量全部在 untracked / 已提交树内，逐条对拍见下。

## 判据（验收命令真跑）

```
node --test scripts/test-image-gate.mjs scripts/test-tide-image-gate.mjs \
  server/tide-image-gate-probe.test.js server/tide-image-gate-prompt.test.js
→ tests 87 / pass 87 / fail 0, rc=0
```

本地绿不构成交付证据：其中 `scripts/tide-image-gate.mjs` / `scripts/test-tide-image-gate.mjs`
为 untracked（`git ls-files` → 0 行，`git log --all -- <二文件>` → 空）。
`notes/2026-12-13-review.md` 含「判据」→ image-gate-reviewed / review-note-lands 两项
形式上满足；但逐条对拍 spec delta 后判 **BLOCK**。

## 打回理由（must-fix）

1. **B1 — shipped CLI 从不配置 wave ledger，request/record/status 真路径全断**（spec R2/R3/R6）
   - `scripts/tide-image-gate.mjs:721-728` 直接 `runCli`，全文件 `configureWaveLedgerDb` 命中 0；
     `lib/wave-ledger.js:91-95` 未配置即抛 `wave ledger used before configureWaveLedgerDb`。
   - 真跑（本轮实测）：
     - `node scripts/tide-image-gate.mjs status --digest $(printf 'a%.0s' {1..64})` → rc=1，同抛错；
     - `node scripts/tide-image-gate.mjs record --digest <64hex> --run 1` → rc=1，同抛错；
     - `node scripts/tide-image-gate.mjs request --change add-image-gate-for-change-pipeline --worktree . --dry-run`
       → rc=1，同抛错（台账查询 :468 先于 dry-run 分支 :513）。
   - 测试为何没抓到：`scripts/test-tide-image-gate.mjs:684` 在测试进程内自配
     `configureWaveLedgerDb`，从未 spawn 真入口。
   - 影响：镜像面 relevant 的树永远点不着火；`wave_events` 中 `drive.image_gate_requested` /
     `drive.image_gate_verdict` 各 0 行；gate 第五检查永久 unknown（fail-closed），机制未闭环。
   - 修法（最小）：入口处 `configureWaveLedgerDb(process.env.TIDE_DB ?? ~/.facet/tide.db)`，同
     `scripts/tide.mjs:975` 口径；补一条 spawn 真入口的 status 用例。

2. **B2 — 1.2 交付不在分支上**（验证链停在 worktree）
   - `git ls-files scripts/tide-image-gate.mjs scripts/test-tide-image-gate.mjs` → 0 行；
     `git log --all --oneline -- <二文件>` → 空。
   - 交付分支 HEAD = `a46cb8361`（= 基线）；`server/tide-task-card.js:381` 的 prompt 指向的
     CLI 在交付树上不存在，worker 照 prompt 跑必 `Cannot find module`。
   - 验收命令含 untracked 文件且判据对缺文件空心：实测 node 26.13
     `node --test scripts/test-image-gate.mjs scripts/__nonexistent__.mjs` → rc=0。
   - 解除：把 1.2 两文件落进交付 commit（并核对 `git show --stat`），或调度岗改判据。

3. **B3 — 交错 record 违反「同 run 重复 record 幂等」Scenario**（spec R3 Scenario 3）
   - 守卫 `scripts/tide-image-gate.mjs:567-573` 只比对**最新** verdict 的 runId。
   - 注入式复现（临时脚本已删）：record 1 → record 1（幂等 ✓）→ record 2（failure）→ 再 record 1
     → verdict 序列 `1:success, 2:failure, 1:success`，run1 双事件、latest 翻回 success，
     掩盖 run2 的 failure。spec 要求「SHALL NOT 产生第二条同 sourceDigest 同 runId 的事件」。
   - 修法：按 (sourceDigest, runId) 查历史事件（非只查 latest），命中即 reused；补交错用例。

## should-fix

- 闭环缺口：`record` 在 scripts/server/lib 无任何自动调用者（grep 零命中），判定只能人工手跑；
  缺定时读者/收尾读者，gate image 检查将持续 unknown。
- 四测试文件无 CI 接线（`.github/` 零命中）——workspace-only，公开 CI 永不执行。

## 四约束

- 只改点名文件：工作树 = 1.2 白名单两文件 untracked + `server/tide-task-card.js` 等已提交面 +
  `.facet-acp-sessions.json`（harness 态）+ verify-*.md notes；特性代码越界零。
- 未 commit：代码文件全部未提交，仅 harness settle 落 notes。
- 未合并 main：基线后无 merge commit（`git log --merges a46cb8361..HEAD` → 空）。
- 未跑全量：只跑本卡四文件套件（87/87）。

## 上轮对照

r4 block 三项（B1 断台账 / B2 未交付 / B3 交错幂等）本轮全部原样存在，未修。
新增绿：R1 纯函数负向对照、R4 gate 四项/kill switch、R5 prompt 行（均在已提交树内且有测试）。
