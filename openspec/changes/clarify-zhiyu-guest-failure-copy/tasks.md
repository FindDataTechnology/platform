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
- [x] 3.3 上产核验（2026-11-10，镜像 `sha-4d5662e`，基线 `a0a2c3de7`）：三层逐项对位——①服务端 `/app/gateway/zhiyu/room-router.js` 的 `retryable` 命中 2；②`ZhiyuEmbedPage-*.js` 命中 `agent_failed_retryable` 1 处；③`ZhiyuRoomPage-*.js` 命中 2 处。分类正确性由六类真实 reason 的脚本比对保证（4 retryable / 2 fatal 全对）。
  注：**没有制造一次真实可重试失败**做端到端肉眼验（要制造 429/5xx 得改上游配置或压测，代价与风险都不值），因此"访客真的看到『正忙』"这一眼仍未取得；这是本项唯一没走到的最后一米，如实记下。

## 实施记录

- 归类判据直接取自演示房生产记录的六类真实 reason（429/502/503/连接错误/405/parked），脚本逐条比对，4 判 retryable、2 判 fatal，全对。
- 未改任何重试行为与计费——只把话说准：忙 ≠ 坏。

## 4. 等待期诚实读数（同批，同一体验面）

- [x] 4.1 实测四席应答耗时 14.5s / 15.3s / 24.4s / 27.0s（a2a ping，2026-11-10）；当时访客侧气泡只有一个「…」，半分钟读作死寂。改为显示**已等 N 秒**，超过 15 秒补一句「上游较慢，仍在等」；气泡不足 3 秒不显示秒数（避免闪烁）
- [x] 4.2 实现：overlay 增 `startedAt`，仅在有气泡时每秒 tick 强制重渲染（无气泡不空转）；验证：`typecheck` + `vite build` 绿
- [ ] 4.3 上产后真机看一次长等待（≥20 秒）的读数递增与提示出现【BLOCKED 2026-11-10：随下一片镜像】
