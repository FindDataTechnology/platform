# 任务：wire-mattermost-notify（通知走 Mattermost，停邮箱）

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 lib/mattermost-notify.js（webhook post 助手 + 测试）；server.js channels.im 接上、邮箱停投 — **verify**: `node --test lib/mattermost-notify.test.js`
- [ ] 2.1 fd-infra-deploy platform values 停邮箱（NOTIFY_EMAIL=off，跨仓成对） — **verify**: values 含 NOTIFY_EMAIL
- [ ] 3.1 verify：真注入 synthetic 通知 → Mattermost 可见 + 邮箱零投递
