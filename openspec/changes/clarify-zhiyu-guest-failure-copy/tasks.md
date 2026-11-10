# Tasks — clarify-zhiyu-guest-failure-copy

## 1. 服务端归类

- [x] 1.1 `room-router.js` 失败分支：按 reason 正则标 `retryable`（429/5xx/ECONN*/ETIMEDOUT/socket hang up/Connection error/timeout/aborted = true；405/parked/未部署/未知 = false），仅对 `agent_failed` 事件附加（`agent_declined_insolvent` 不附）；验证：六类真实 reason 归类脚本全对（4 retryable + 2 fatal）
- [x] 1.2 `meta.reason` 仍保留（进日志/运维视角），但**不出现在任何访客可见文案**；验证：访客侧只渲染固定词条，代码审查确认无 reason 插值

## 2. 访客与站内文案

- [x] 2.1 嵌入页：新增 `agent_failed_retryable: 「接待席位正忙，请稍后再问一次」`，`labelFor()` 按 `meta.retryable` 选词条，白名单同时容纳两个 key；验证：`npm --prefix web run typecheck` 绿
- [x] 2.2 站内房间页：`zhiyu.event.agent_failed_retryable` 词条（五语）+ 白名单 + key 派生按 `meta.retryable`；验证：typecheck + `check:locales` 五语绿
- [x] 2.3 五语词条：zh-CN/en/es/fr/ja 各自真翻，不回落中文；验证：`npm run check:locales` 报 all 5 locales OK

## 3. 回归与收口

- [x] 3.1 zhiyu 七套件回归；验证：76/76 绿
- [x] 3.2 `openspec validate clarify-zhiyu-guest-failure-copy --strict`；验证：绿
- [ ] 3.3 上产后在真机看一次「正忙」文案——需构造一次可重试失败（或等上游抖动）【BLOCKED 2026-11-10：随下一片镜像；验证方式：临时把某席的 a2a 端点指向不可达地址触发连接错误，看访客侧显示「正忙」而非「出了点问题」】

## 实施记录

- 归类判据直接取自演示房生产记录的六类真实 reason（429/502/503/连接错误/405/parked），脚本逐条比对，4 判 retryable、2 判 fatal，全对。
- 未改任何重试行为与计费——只把话说准：忙 ≠ 坏。

## 4. 等待期诚实读数（同批，同一体验面）

- [x] 4.1 实测四席应答耗时 14.5s / 15.3s / 24.4s / 27.0s（a2a ping，2026-11-10）；当时访客侧气泡只有一个「…」，半分钟读作死寂。改为显示**已等 N 秒**，超过 15 秒补一句「上游较慢，仍在等」；气泡不足 3 秒不显示秒数（避免闪烁）
- [x] 4.2 实现：overlay 增 `startedAt`，仅在有气泡时每秒 tick 强制重渲染（无气泡不空转）；验证：`typecheck` + `vite build` 绿
- [ ] 4.3 上产后真机看一次长等待（≥20 秒）的读数递增与提示出现【BLOCKED 2026-11-10：随下一片镜像】
