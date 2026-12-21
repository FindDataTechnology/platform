---
story: none
story_exempt_reason: "纯工具/调度基建：修复 2026-12-21 大卡在 doubao-cdp 小时窗/并发满时不出车道兜底、以及 tide-slot-hour-window-fallback 交付未合入主线导致的小时窗兜底缺失；用户 2026-12-21 裁决：大卡溢出 claude-acp/codex-acp 合计 live≤8"
---

# Proposal: tide-bigcard-harness-fallback — 补回小时窗兜底，让大卡在 CDP 饱和时真正溢出到 codex/claude 兜底池（合计 live≤8）

## Why

（2026-12-21 巡检现场实证）

1. **`tide-slot-hour-window-fallback` 代码从未进主线**：
   - 交付提交 `ab8b874da5` 仅在 `drive/slot-hour-window-fallback`（及远端同名分支）；
     `git merge-base --is-ancestor ab8b874da5 main` 为 NO；但
     `openspec/changes/archive/2026-12-21-tide-slot-hour-window-fallback` 已被归档。
   - 主线 `lib/harness-ladder.js` 缺 `pickHarnessForWindow`，`scripts/tide-slot-worker.mjs`
     的 `runLane` 仍固定 `--harness process.env.FACET_HARNESS || defaultHarness()`（只读
     priority[0] = `doubao-cdp`），`scripts/tide-drive.mjs::roundHarnessChoice` 仍内联旧规则。
2. **大卡声明 `harness: doubao` 压过体量分层，cdp 满窗后无路可走**：
   - `resolveCardHarness` 链为 `换人 > declared > agent > tiered > rolePref > ladder`，大量在途
     `tasks.yaml` 卡显式声明 `harness: doubao` → 归一为 `doubao-cdp`。
   - `applyHarness429Fallback` 仅在 `~/.facet/dispatch/harness-429.json` 冷却未过期时换人；
     当前记录均已过期。`admitSession` 遇 `max-new-per-hour-for-harness` / `max-harness-sessions`
     返回 `{ok:false}`，runner 留卡 `offered` 后 `continue`，没有尝试其他 harness。
   - 现场: `doubao-cdp` 140/h 窗满，`offered` 卡反复空领被拒；`doubao-acp` 近 1h 仅 ~11 次、
     `claude-acp` 1 live、`codex-acp` 0，余量充足。
3. **claude-acp + codex-acp 合计 live≤8 尚未成为 enforceable 配额**：
   - `harness.json` 无 `claude-acp` 配置（无 model），`priority` 无 `claude-acp`，
     `limits` 无跨 harness 合计池字段；`admitSession` 只判全局/单 harness/pack。
   - `tide-drive.mjs::harnessForRound` 的 `creds` 只有 `{claude: ...}`，`codex-acp` 永远缺凭据，
     且现有 `roundHarnessChoice` 用 `creds[name] !== true`，窗满时选不到任何备胎。

## What Changes

1. **恢复并适配小时窗兜底（profile 驱动，canonical 名）**：
   - `lib/harness-ladder.js` 新增 `pickHarnessForWindow({ primary, priority, perHourFor, openedInWindow, creds })`
     （`nearFull = opened >= cap - 2`，`cap<=2` 时取 `cap`；有限正数才算 cap，`Infinity/"unlimited"` 不限；
     主满时沿 priority 找第一个 `creds[name] === true && !nearFull(name)` 的 harness；无人可换回 primary）。
   - `scripts/tide-slot-worker.mjs` 新增可注入/可测试的 `async harnessForSpawn({env, sqlQuery, now, creds})`，
     读 `FACET_HARNESS_CONFIG`/`~/.facet/harness.json` 的 priority、perHarnessPerHour 与
     `session_budget` 近 1h 按 agent 计数；priority/perHour/agent 统一 `canonicalHarnessName`，
     用共享 `lib/harness-availability.js` 填 creds；`FACET_HARNESS` 显式覆盖仍最高，读不到回退 `defaultHarness()`。
   - `scripts/tide-drive.mjs::roundHarnessChoice` 改为委托 `pickHarnessForWindow`（行为逐值不变）；
     `harnessForRound` 传全量 `creds`（含 `doubao-cdp/doubao-acp/codex-acp/claude-acp`）并归一 config keys。
2. **大卡容量兜底（不只是 429 冷却）**：
   - `scripts/lib/harness-tiering.mjs` 新增纯函数
     `applyBigCardCapacityFallback(resolved, { big, snapshot, perHourFor, perHarness, pool, available })`：
     - 仅当 `big && harness === "doubao-cdp"` 且 cdp 小时窗 nearFull（cap-2）或 cdp live 达
       `perHarness["doubao-cdp"]` 时触发；
     - 目标仅 `pool.members`（默认 `["codex-acp","claude-acp"]`，顺序即优先序）；合计 live
       `sum(liveByHarness[m]) >= pool.maxLive` 时不溢出（等待/交 cdp 窗口），池成员自身小时窗/并发满也跳过；
     - 返回带 `capacityFallbackFrom`/`capacityFallbackReason` 的结果；其它 harness/小卡原样返回。
   - `lib/wave-ledger.js` 新增 `sessionBudgetHarnessSnapshot({ now, windowMs, ... })`：先 reap stale
     再给 `liveByHarness` / `openedInWindow` 快照（read 面与 admit 同源）。
   - `scripts/tide-run-backlog.mjs` 每卡只解析一次有效 harness（`resolveCardHarness` → 429 fallback →
     capacity fallback），外圈 `cardExec` 与 `facetChatRunner` 执行/`turnDeadlineMs` 共用同一结果
     （修复 `agentDecl` 在 5934 处漏传与多处重解析漂移）；仅在 `dispatchTask` 真正派发时记录
     `task.harness_capacity_fallback` 事件与日志；同时把 `cardModel` 的选择修正为跨 harness 时
     优先 config model / `smartModelOf(harness)`，不再把 lane 的 doubao 模型带给 claude/codex。
3. **兜底池合计 live≤8 的原子配额**：
   - `facet/cli/harness-config.mjs`: `limits` 新增可选 `perHarnessPools`（`{poolId: {members, maxLive}}`），
     补 `LIMIT_KEYS`、`validateHarnessPrefs` 校验与 `harnessPoolFor({ id, config })` 读取归一。
   - `lib/wave-ledger.js::admitSession` 新增可选 `harnessPool`；当被 admit 的 `agent` 属于 pool.members 时，
     在同一个 IMMEDIATE 事务内统计 `agent IN (members)` 的 `closed_at IS NULL` 行数，
     `liveForPool >= maxLive` 返回 `{ok:false, reason:"max-harness-pool-live"}` 并落拒绝行；
     runner 对所有 `claude-acp`/`codex-acp` 卡（无论声明还是容量兜底）传入该池配置，保证并发竞态不超 8。
4. **本机配置与测试**：
   - 更新 `~/.facet/harness.json`（运维面，备份后）：补 `models.claude-acp="fable"`，
     `priority` 末尾补 `claude-acp`，`limits.perHarnessPools["big-card-fallback"]={members:["codex-acp","claude-acp"],maxLive:8}`。
   - 新增/扩展测试：`scripts/test-slot-hour-window-fallback.mjs`、
     `scripts/test-harness-tiering.mjs`（capacity fallback 纯函数）、
     `lib/session-budget-pack.test.js` 或新测试（admit pool cap 真 SQLite 链路）、
     `facet/cli/harness-config.test.mjs`（perHarnessPools 读写/校验）、
     `scripts/test-card-model-follows-harness.mjs`（跨 harness 模型不串）。

## 判据（能红能绿）

- `node --test scripts/test-slot-hour-window-fallback.mjs`：窗口满切换 / 未满回归 / 无人可换 /
  `FACET_HARNESS` 显式覆盖 / slot-worker 真计数。
- `node --test scripts/test-harness-tiering.mjs`：大卡 cdp nearFull 或 live 满 → 溢出池首选 codex-acp，
  无 codex 凭据 → claude-acp；池 live=8 → 不溢出；小卡/非 cdp/未满 → 原样。
- `node --test lib/session-budget-pack.test.js`（或独立新测试）：pool members 合计第 9 个 admit 被拒
  `max-harness-pool-live`，非成员照常，拒绝行落库，关闭一个后可再 admit。
- `node --test facet/cli/harness-config.test.mjs`：`perHarnessPools` round-trip、未知 key 拒绝、
  `harnessPoolFor` 归一；`validateHarnessPrefs` 读/写同源。
- `node --test scripts/test-card-model-follows-harness.mjs`：claude-acp/codex-acp 得到各自模型。
- `openspec validate tide-bigcard-harness-fallback --strict` 通过。

## Out of scope

- 不改变小卡 declared/体量路由规则；不新开豆包账号；不改 gate/merge 流程。
- 不修改 429 冷却文件格式与既有换人事件语义（仅在容量维度追加兜底）。
- 不改动 `TIDE_SESSION_MAX_LIVE` 全局并发值（仍 24），不改 pump 调度结构。