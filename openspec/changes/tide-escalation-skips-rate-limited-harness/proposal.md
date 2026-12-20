---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：换人阶梯不感知 harness 可用性——claude 空转换人目标 doubao 正 429 限流，落手即把卡打成 failed（用户 goal：反过来优化 tide）"
---

# Proposal: tide-escalation-skips-rate-limited-harness — 换人目标跳过限流冷却中的 harness，无人可换就留在原 harness，而不是交给 429 的 harness

## Why（2026-12-19 22:58 / 23:35 巡检 #16/#17 实测）

- 21:55 为了绕开豆包 429，`~/.facet/harness.json` 的 `priority` 改回 `["claude","doubao"]`。
  `lib/no-deliverable-escalation.js` 的换人目标从 priority 派生：`escalationTarget("claude") = "doubao"`
  ——**claude 空转两轮 → 换到正被 429 限流的 doubao → 秒失败**。
- 实证 2 例（同一天、改回 priority 后不到 1 小时）：
  - `bl-tide-public-surface-sync--1.2`：22:58:22 `task.harness_escalated {from: claude, to: doubao, reason:
    opening_only_no_deliverable, streak: 2}` → 22:58:29 `task.settled {error: "facet chat exited 1:
    facet: ACP Too many requests. Please try again later. (error code 710022004)"}` → 22:58:37 failed；
  - `bl-tide-dashboard-story-evidence-batch1--1.1`：23:35:25 同形状换人 → 23:35:51 同文本 429 → failed。
  `tide list --all --json` 显示两张卡至今 failed；`tide requeue` 也救不回——`escalationFor` 仍按
  `task.convergence` 的 streak 判 to=doubao（`emit:false` 也会 `final = decideCardHarness({escalate:true,
  escalateTo:"doubao"})`），重派即再撞 429。
- 机理：`resolveCardHarness`（`scripts/tide-run-backlog.mjs:3419+`）选换人目标时只看 `ladder`
  顺序，不看目标 harness 此刻可不可用（`health` 参数只喂给 `biasHarnessOnBusy`）；`lib/harness-ladder.js`
  的 `nextHarness`/`escalationTarget` 也没有「跳过不可用者」的语义。在途 `tide-acp-rate-limit-backoff`
  只做 429 归类/退避/requeue，不解决「换人把卡送给限流中的 harness」。
- 已查：无现存 change 覆盖（`multi-harness-ladder` 只做阶梯可配置化；`tide-acp-rate-limit-backoff`
  不含换人目标选择）。

## What Changes

1. **阶梯纯函数加「跳过不可用」**：`lib/harness-ladder.js` 的 `nextHarness`/`escalationTarget`
   接受可选 `skip: string[]`（或 `available: string[]`）——返回阶梯里 `current` 之后第一个不在 skip/在
   available 里的 harness；一个都没有（全是限流中 / 已到末尾）→ 返回 null（不 wrap）。
2. **换人解析读可用性**：`resolveCardHarness` 新增注入参数 `unavailableHarnesses: string[]`（由
   `scripts/tide-run-backlog.mjs` 每轮从台账算一次：近 `TIDE_RL_COOLDOWN_MS` 默认 10 分钟内，该 harness
   的 `task.settled` 证据 `evidenceRef.error` 含 `710022004` 或 `Too many requests` 即视为冷却中）；
   `escalationFor` 传 `skip: unavailableHarnesses`：目标全被跳过 → 返回 null（**不换人**，卡留在 base
   harness 重试；`from=claude` 时不会再把卡交给 doubao）；有可用目标时行为与现在逐值一致（无 429 证据
   的夹具不变）。
3. **CLI 回归测试**：新增 `scripts/test-escalation-skips-rate-limited.mjs`（临时 SQLite 台账夹具，不写真实库）：
   - A1：卡声明 claude + 连续 2 轮 `task.convergence{reason: opening_only_no_deliverable}` + 台账近 5 分钟
     一条 doubao `task.settled{error:"…710022004…"}` → `resolveCardHarness` 返回 `harness=claude`
     且 `escalation === null`（不写 `task.harness_escalated`）；
   - A2：同一夹具去掉那条 doubao 429 settle 证据（或把它挪到 10 分钟窗口外）→ 换人照旧 `to: doubao`
     （回归）；
   - A3：阶梯 `["claude","doubao","qwen"]` + skip `["doubao"]` + current claude → `escalationTarget`
     返回 `"qwen"`；skip 全阶梯 → null；
   - 突变自证：把 `skip` 过滤删掉 → A1 返回 doubao，用例红。

## 判据（能红能绿）

- 见上 A1–A3，全部写进 `scripts/test-escalation-skips-rate-limited.mjs` 的 `node --test` 断言；
  A1 是主线（限流期不再制造 429-failed 卡），A2 证明无 429 证据时行为不回归。

## Out of scope

- 不改豆包恢复探测/`harness.json` 的 priority 切换逻辑（另行 cron 任务）；
- 不把两张已 failed 卡手工改回（属巡检处置：本 change 落地后 requeue 即可落到 claude）；
- 不做通用 harness 健康度熔断（只做换人目标的 429 冷却跳过）。