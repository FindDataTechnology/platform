# 任务：wire-mattermost-notify（通知走 Mattermost，停邮箱）

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 lib/mattermost-notify.js（webhook post 助手 + 测试）；server.js channels.im 接上、邮箱停投（NOTIFY_EMAIL=off 开关） — **verify**: `node --test lib/mattermost-notify.test.js`
- [ ] 3.1 verify：真注入 synthetic 通知 → Mattermost 频道可见 + 邮箱零投递
- [ ] (跨仓，另立) fd-infra-deploy 告警链停邮箱——该仓自己的 change 承接，不走本计划（单仓契约）
