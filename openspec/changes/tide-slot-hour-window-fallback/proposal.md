---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：pull 槽位小时窗满了不会换下一个 harness（push 模式 roundHarnessChoice 会），豆包 90/h 打满后 14 槽空转（用户 goal：尽量让豆包一小时跑满 90 次，同时不浪费槽位）"
---

# Proposal: tide-slot-hour-window-fallback — pull 槽位小时窗满了换下一个有余额的 harness，而不是抱着满窗的 harness 空转

## Why（2026-12-20 01:37–01:41 巡检 #19 实测）

- 00:01 豆包恢复切换后 `harness.json`：`priority=["doubao","claude"]`、
  `limits.perHarnessPerHour={doubao:90, claude:"unlimited"}`。
- 01:37 豆包滑动小时窗打满（`session_budget` 近 60 分钟 `agent='doubao'` 93 行 ≥ 90）。之后：
  - `tide budget status`：`free=13`（01:39 为 `free=14`），`session_budget WHERE closed_at IS NULL`
    仅 4 行（doubao 3 + null 1）——**18 槽只用了 4 个，14 个空转**；
  - `/tmp/pull-slots.log`（L154453–155781 反复出现）：
    `窗口满：1 卡留 offered 待下一窗（harness=doubao 小时窗拒绝 max-new-per-hour-for-harness，本窗口已开 136 个；余卡不再逐卡重试）；建议改 --harness claude 续跑（该 harness 声明不限每小时新建）`
  - 空转要等滑动窗回落到 <88 才自动解除（最长约 1 小时），窗口期越满空转越久。
- 根因（两处）：
  1. `scripts/tide-slot-worker.mjs:160` 每条 lane 都硬传 `--harness process.env.FACET_HARNESS || defaultHarness()`；
     `defaultHarness()` 只读 `priority` 首位（doubao），不看 `perHarnessPerHour` 与当前小时窗用量；
  2. `scripts/tide-run-backlog.mjs` 收到 `--harness doubao` 后按 doubao 的 `perHarnessPerHour=90` 拒派
     （`lib/wave-ledger.js:1568 max-new-per-hour-for-harness`），只在文案里「建议改 --harness claude 续跑」，
     不会自动改。
- 对照：push 模式（`tide-drive.mjs::harnessForRound()` → `roundHarnessChoice`）**已经**在主力窗满
  （cap−2 留余量）时把轮级 harness 切到 priority 下一个有额度、有凭证的 harness；pull 槽位没有这一层。
- 已查无现存 change 覆盖：`multi-harness-ladder` 只把 11 处字面量改成阶梯派生（仍取 priority 首位当固定
  harness）；`tide-acp-rate-limit-backoff` 只管 429 退避；`tide-budget-aware-ordering` 只做提示文案。

## What Changes

1. **阶梯纯函数加「按小时窗选 harness」**：`lib/harness-ladder.js` 新增
   `pickHarnessForWindow({ primary, priority, perHourFor, openedInWindow, creds })`（把
   `roundHarnessChoice` 的 nearFull 规则提炼成共享纯函数，rule 逐值一致：`opened >= cap − 2` 即 nearFull，
   `cap` 为有限正数才算；`Infinity`/`"unlimited"`/缺省 = 不限）：
   - primary 未满 → 返回 primary；
   - primary 满 → 沿 priority 找第一个 `creds[name] !== false && !nearFull(name)` 的 harness；
   - 一个都没有 → 返回 primary（让 admit 诚实报窗口拒绝）。
2. **pull 槽位每次派 lane 前算一次窗口**：`scripts/tide-slot-worker.mjs` 把 L160 的
   `process.env.FACET_HARNESS || defaultHarness()` 换成 `FACET_HARNESS || harnessForSpawn()`：
   读同一份 `harness.json`（`FACET_HARNESS_CONFIG` 优先），用现有 `sql()` 查
   `SELECT agent, COUNT(*) FROM session_budget WHERE opened_at > now-3600000 GROUP BY agent`
   得 `openedInWindow`，调 `pickHarnessForWindow` 选本 lane 的 `--harness`；读不到配置/查询失败回退
   `defaultHarness()`。`FACET_HARNESS` 显式覆盖仍最高。
3. **`tide-drive.mjs::roundHarnessChoice` 改为委托同一纯函数**（行为逐值不变，防两套规则漂移）。
4. **回归测试**：新增 `scripts/test-slot-hour-window-fallback.mjs`（`node --test`，临时 SQLite 台账夹具，
   不写真实库）：
   - A1：`priority=["doubao","claude"]`、`perHourFor={doubao:90, claude:"unlimited"}`、
     `openedInWindow={doubao:88}`（cap−2 边界）→ `pickHarnessForWindow` 返回 `"claude"`；
   - A2：`openedInWindow={doubao:10}` → 返回 `"doubao"`（回归：没满就还是豆包）；
   - A3：doubao 95 + claude 30（claude 声明有限上限 20，也满）→ 返回 `"doubao"`（无人可换，诚实拒派）；
     以及 claude `"unlimited"` + doubao 95 → 返回 `"claude"`；
   - A4：`slot-worker` 的 `harnessForSpawn()` 用夹具（`FACET_HARNESS_CONFIG` 指向临时 harness.json +
     临时台账 session_budget 行）返回 `"claude"`；`FACET_HARNESS=claude2` 时显式覆盖仍返回 `claude2`；
   - 突变自证：把 `pickHarnessForWindow` 的 nearFull 分支删掉 → A1 返回 `doubao`，用例红。

## 判据（能红能绿）

- 见上 A1–A4，全部写进 `scripts/test-slot-hour-window-fallback.mjs` 的 `node --test` 断言；
  A1 是主线（豆包 90/h 窗满后槽位自动走 claude，不再 14 槽空转），A2/A3 证明不回归、无人可换时不乱来。

## Out of scope

- 不改 `harness.json` 的 priority / perHarnessPerHour 数值（用户口径：doubao 90/h、claude 不限）；
- 不改 push 模式已有的轮级切换语义（只把它提炼为共享纯函数，逐值一致）；
- 不做 harness 健康度熔断/429 退避（属 `tide-acp-rate-limit-backoff` / `tide-escalation-skips-rate-limited-harness`）；
- 不动 `scripts/tide-launch.sh` 里 proposer/dispatcher 两处 `--harness claude`。