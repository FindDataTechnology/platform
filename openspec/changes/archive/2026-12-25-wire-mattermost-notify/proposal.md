---
story: none
story_exempt_reason: "纯工具/测试基建：通知通道实装——行为由 add-ops-blueprint 的 us-alert-reaches-human 故事承载（该故事判据即本 change 验收）；本 change 只做通道代码，不另声明故事"
---
# Proposal: wire-mattermost-notify

## Why（用户 12-12 多次重申，原话）

「我说过很多次邮箱不要发到我的邮箱，发到 im 的 mattermost 里」。

代码现状（已核实）：`server.js` channels 里 `email` 已实装并在投递；`im: null`
（注释自认无 email→chatKey 索引，诚实标 not-wired）。集群 Mattermost 是活的：
`MATTERMOST_WEBHOOK_URL` 已以 secret `mattermost-alert-webhook-infra` 注入
platform pod（fd-infra-deploy platform.yaml）。

## What Changes

1. paas-tide `server.js`：channels.im 实装为 Mattermost webhook post
   （`MATTERMOST_WEBHOOK_URL` + 可选 `MATTERMOST_DEFAULT_CHANNEL`），
   投递策略 IM 优先、邮箱停投（`NOTIFY_EMAIL=off` 或等价开关）。
2. fd-infra-deploy：告警链停邮箱投递——该仓自己的 change 承接（tasks.yaml 是单仓计划契约，
   不能与 --repos 组合；跨仓成对拆成两仓各自派发）。

## 判据（用户口径：真消息、零邮箱）

- 注入 synthetic 通知 → ①Mattermost 目标频道 5 分钟内可见（真消息截图/消息 id）；
  ②邮箱零投递（smtp 侧不出现该消息）。
- 单测绿不是判据。
