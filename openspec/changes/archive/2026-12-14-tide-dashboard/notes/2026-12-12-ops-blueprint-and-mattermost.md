# 运维蓝图 + Mattermost 通知（用户 12-12 21:55 交办，7e 转达 + 协调岗事实输入）

## 需求 1：通知必须走 Mattermost，停邮箱（用户原话，多次重申）

「我说过很多次邮箱不要发到我的邮箱，发到 im 的 mattermost 里」。

**代码现状（本机核实）**：`server.js` channels 定义里 `email` 已实现并在投递；
`im: null` —— 注释自认「bot_chats 按 (bot,chatKey) 键、无 email 索引，猜错发到
别人对话是最坏失败，所以诚实标记 not-wired」。但集群 Mattermost 是活的：
`MATTERMOST_WEBHOOK_URL` 已以 secret `mattermost-alert-webhook-infra` 注入
platform pod（fd-infra-deploy platform.yaml:131），告警链在用。

**最小形态**：channels.im = Mattermost webhook post 到配置频道
（`MATTERMOST_WEBHOOK_URL` + 可选 `MATTERMOST_DEFAULT_CHANNEL`）；单用户本地形态
可简化为默认频道。投递策略**IM 优先、邮箱停投**（`NOTIFY_EMAIL=off` 或等价）。

**验收判据**：注入一条 synthetic 通知后——①Mattermost 目标频道 5 分钟内可见；
②邮箱零投递（smtp 侧不出现该消息）。跨仓：paas-tide server.js（通道实装）与
fd-infra-deploy（告警链停邮箱）成对派发。

## 需求 2：补全运维蓝图（用户原话「你在 tide 里面补全运维的蓝图吧」）

现状：product-blueprints/ 六块无 ops.yaml；今晚事故链（cheap-7 DiskPressure →
platform 单点挂 → edge 上游旧 IP → 通知全 502 dead_letter → 告警命运共享）无故事承载。

建议故事（提案岗成文时逐条转正）：
- **us-alert-reaches-human**：任何告警最终能触达人——Mattermost 主通道，邮箱禁投；
  判据=上面通知验收判据。
- **us-single-point-freedom**：关键服务无单点（platform 解钉死含数据迁移，未完成）。
- **us-edge-multi-live**：公网入口多上游多活（Caddy，unpin 5.1 在做）。
- **us-disk-pressure-cycles**：磁盘压力循环有闸（GC 阈值 + prune 纪律；cheap-6/7 两次实证）。
- **us-backup-restore-rehearsed**：备份恢复演练（runbooks/state-backup-gates.md 已有）。

**载体**：新 change `add-ops-blueprint`（proposal + ops.yaml + tasks.yaml 每故事接线）；
通知实装另立 `wire-mattermost-notify`（跨仓成对卡：paas-tide + fd-infra-deploy）。

**纪律**：提案岗写蓝图与 change；实施岗实装；跨仓用 --repos 成对派发；验收=真
Mattermost 消息 + 邮箱零投递（不是单测绿）。
