# 巡检岗备忘：Mattermost 命运共享（待正式成卡，2026-12-14 04:10 b7 记录）

## 事实

- 2026-12-14 用户指令「告警只走 IM、不发邮件」（邮件按量计费）已落地：全部 11 条告警线
  走 Mattermost webhook，唯一的 smtp 漏网 node-health-alerts 已切 webhook（04:00 轮
  sent:3 failed:0 实证）。
- 由此产生新依赖：**告警链的可用性现在完全依赖 Mattermost 自身**。而 Mattermost 的
  PG/Redis/Web 全部钉在 cheap-5 单节点上（kubectl -n mattermost get pods -o wide 可复核）。
- 历史实锤（12-10 记录在 node-health-alerts 旧 _note）：cheap-5 死 40 小时期间，节点告警
  每 30 分钟正确判出 firing、webhook 全部 HTTP 502 dead_letter——监控与被监控对象同命。
- 当前 webhook URL 已从公网 im.finddatatech.cloud 改为集群内直连
  （mattermost-web.mattermost.svc:8065），不再依赖 edge，但**节点级命运共享未解**：
  cheap-5 死 → Mattermost 死 → 所有告警无声。

## 建议的卡（巡检岗正式成卡时按 blueprint-first 走）

标题：Mattermost 脱单节点（迁出 cheap-5 或 HA）
动机：告警链唯一出口不能与告警对象同节点。
可选方案（实施岗定）：
- a）PG 迁独立节点 + web 多副本（redis 可单点）；或
- b）Mattermost 整体迁 tencent 数据集群（与被监控的 cheap 舰队物理隔离）；或
- c）最小可用：web 多副本 + 节点亲和反 cheap-5 反 cheap-6。
验收判据（必须先证会在真实故障上触发）：
- 负例自证：eligible 节点上杀 web 进程，webhook 仍 200；
- 命运共享负例：被监控节点 NotReady 时告警仍送达（对 cheap-5 做 drain 演练或模拟）。
