---
stories: [us-tide-dispatch-resilience]
---

## Stories

- us-tide-dispatch-resilience

# Proposal: tide-acp-rate-limit-backoff — ACP 429 限流不再把卡打成 failed 终态：环境级短冷却 + 重启首拍渐入限并发

## Why（2026-12-19 21:05–21:25 巡检 #15 实测）

- 21:05:50 泵重启（PG 演练回滚后）第一拍：`tide drive: 20 launch(es), 55 skip(s), free=21` 一次拉起 20 条
  lane；21:06–21:25 台账出现 33 次 `task.settled` 证据 `facet: ACP Too many requests. Please try again later.
  (error code 710022004)`，31 张卡 `running → failed`（failed 16→42，ready 19→50 是我逐张 `tide requeue` 31 张
  之后才回去的）。
- 根因三层：
  1. **429 不在环境级文本正则里**：`scripts/tide-run-backlog.mjs` 的 `envKillByText` 没有
     `Too many requests` / `710022004` / HTTP 429 字样，只能靠结构探针兜底；就算判成环境级，
     `ENV_KILL_ATTEMPTS = 2` 且固定等 30s（约 1 分钟窗口），而这一波限流持续约 20 分钟；
  2. **重试耗尽落 failed 终态（死路）**：环境级重试用完即 throw → dispatch settle 为 `failed`，
     没有自动回收路径；31 张全靠人工逐张 `tide requeue`；
  3. **重启首拍无渐入**：free=21 时一拍 launch 20（thundering herd），自造 429。
- 影响：每次停泵/重启（包括即将到来的 PG 默认切换）都会重演「一波卡 running→failed 卡死，必须人工救」。

## What Changes

1. **429 归环境级 + 短冷却**：`envKillByText` 认 `Too many requests` / `710022004` / HTTP 429；
   命中限流（或 CDP/运行时不可用等 outage）时**不做进程内 30s 重试**（2026-12-23 决策：换号前重试白烧额度），
   直接给 harness 记短冷却（429 默认 5min，`HARNESS_429_COOLDOWN_MS` 可配）并抛 `ENV_INFRA_ERROR` →
   卡按 `interrupted` 语义回 ready，不消耗 steward 尝试预算、不落 `failed` 终态。
2. **重启首拍渐入**：`tide drive` 在 launcher 刚启动的首拍（或启动标记存在时）限制 launch 数
   （≤4/拍），后续拍逐拍放宽到正常上限；skip 行具名 `restart_ramp`。
3. **failed 的 429 证据可自愈**：`tide inspect --apply` 对 settle 证据匹配 429 的 `failed` 卡
   走 requeue 同路径回 ready，写具名事件 `task.requeued_env_429`。