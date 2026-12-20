---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：上游 LLM 网关 504/ENV_INFRA_ERROR 时 tide 对 interrupted→ready 的卡没有冷却，18 个槽每 ~10 分钟循环重领空烧（2026-12-20 12:16–13:43 实测 30 次 interrupted、0 交付）——补 env-infra 冷却闸，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-env-infra-cooldown — 环境级失败（ENV_INFRA_ERROR）记冷却闸，不再每 ~10 分钟重领空烧 18 个槽

## Why（2026-12-20 13:37–13:45 巡检 #32 实测）

- 12:16:44 起上游 LLM 网关持续返回 `ACP Internal error: API Error: 504 超时: 上游请求超时: error sending request: client error (Connect): tcp connect error: Operation timed out (os error 60)`。
  台账：12:00 小时 12 张、13:00 小时 19 张 `task.settled{reason:interrupted}`（`evidenceRef.code=ENV_INFRA_ERROR`，`countsAsFailure=false` → settle 回 ready）；
  13:30:55–13:33:14 一批 13 张 claim → 13:40:49–13:43:09 同一批全部 interrupted → 13:43:21–13:43:38 立刻又被 claim（新一轮）。
  即：**每 ~10 分钟一轮「claim → 等 10min 504 → interrupted → ready → 立刻重领」**，18/18 槽全被空烧。
- 本机实测上游：`https://token.finddatatech.cloud/v1/models` 0.29s 回 401（网关活着）；但 4 个模型
  （`deepseek-v4.1-flash` / `deepseek-v4-pro` / `glm-5.3-flash` / `google/gemma-4-26b-a4b-it:free`）的 `/chat/completions`
  25s / 15s 读超时（上游挂起）——不是我们这一侧的配置错。
- 机制缺口：
  - `server/tide-dispatch.js:153-163 reasonOf()` 把 `ENV_INFRA_ERROR` 映射为 `interrupted`（回 ready，永不失败，重试无上限）；
  - `scripts/tide-run-backlog.mjs:5750-5763` 的 admit 前冷却闸只认 429（`~/.facet/dispatch/harness-429.json`），对 ENV_INFRA 无效；
  - `scripts/tide-run-backlog.mjs:5885` 的 429 停派闸同样只匹配 `Too many requests|710022004|HTTP 429`，`environment-level` 不入闸。
  - 结果：一次持续 >1.5h 的环境故障里 0 交付（自 07:50:30 起全系统真卡 done=0，≈5h55m），queued 400+ 张真正能干的活一张也派不出去。
- 已查无现存 change 覆盖：`tide-acp-rate-limit-backoff`（只做 429 归类/退避/requeue）、`tide-interrupted-task-resume`（重启后回收）、`tide-escalation-skips-rate-limited-harness`（换人跳过限流 harness）、`tide-slot-hour-window-fallback`（小时窗换 harness）均不覆盖 ENV_INFRA 冷却。

## What Changes

1. `scripts/tide-run-backlog.mjs`
   - 新增环境级冷却存储 `~/.facet/dispatch/env-infra-cooldown.json`（路径可由环境变量 `TIDE_ENV_INFRA_COOLDOWN_FILE` 覆盖，测试用）：
     形如 `{streak, until, at, taskId}`；
   - 新增导出 `noteEnvInfraCooldown(taskId, now = Date.now())`：`streak+1`，冷却时长按 60s → 120s → 240s → 480s 递增、480s 封顶，`until = now + cooldownMs`，落盘并返回 `{streak, until, cooldownMs}`；
   - 新增导出 `envInfraCooldownMs(now = Date.now())`：剩余毫秒（无文件 / 已过期 → 0）；
   - 新增导出 `clearEnvInfraCooldown()`：清 streak（任何一张卡 `ok` 结算后调用）；
   - `dispatchTask(...)` 返回 `outcome.ok === false && outcome.reason === "interrupted"` 且 error 文本匹配 `/environment-level|ENV_INFRA/`（即 ENV_INFRA_ERROR 路径）→ 调 `noteEnvInfraCooldown(task.taskId)` 并停止本 run 后续派发（余卡留 offered；同 429 的 `rateLimitedStop` 写法）；
   - admitSession 前的冷却闸（紧挨 429 冷却闸，`!persistent` 分支内）新增一条：`envInfraCooldownMs() > 0` → `budgetRefusals.push({taskId, reason: "env_infra_cooldown", live: 0, openedInWindow: 0})`、卡留 offered，不 admit、不占槽、不烧小时窗。
2. 新增回归测试 `scripts/test-env-infra-cooldown.mjs`（`node --test`；`TIDE_ENV_INFRA_COOLDOWN_FILE` 指向临时文件，不碰真实 `~/.facet`）：
   - 无冷却文件 → `envInfraCooldownMs() === 0`；
   - 连续 `noteEnvInfraCooldown` 5 次（注入固定 `now`）→ 冷却依次 60000 / 120000 / 240000 / 480000 / 480000 ms；`envInfraCooldownMs(now+1)` 分别为 59999 / …；
   - `envInfraCooldownMs(until + 1) === 0`（到期自动失效）；
   - `clearEnvInfraCooldown()` 后 streak 归零，下一次 note 回到 60000ms。
   改前必红（模块尚无这组导出：`import` 得到 `undefined` 直接抛）；改后绿。

## Out of Scope
- 不改 `~/.facet/harness.json` / 不换 provider；不改 429 冷却语义；不做多 provider 故障转移（另立项）。