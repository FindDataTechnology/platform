---
story: none
story_exempt_reason: "运维蓝图产线载体——产出 product-blueprints/ops.yaml 的产品意图文本；五条故事的真实交付在既有 change（platform-single-node-unpin / wire-mattermost-notify / cheap 盘压治理 / runbooks）里，本 change 只承载蓝图文本本身"
---
# Proposal: add-ops-blueprint

## Why（用户 12-12 21:55 交办，7e 转达）

用户原话：「你在 tide 里面补全运维的蓝图吧」。现状 `product-blueprints/` 七份蓝图
无一份覆盖运维面；今晚事故链（cheap-7 DiskPressure → platform 单点挂 → edge 上游旧
IP → 通知全 502 dead_letter → 告警命运共享）没有任何故事承载，运维知识散落在
runbooks 与事故记忆里。

## What Changes

产出 `product-blueprints/ops.yaml`（产品蓝图 v1），五条故事（提案岗成文时逐条
转正、补判据与 out_of_scope）：

- us-alert-reaches-human：任何告警最终能触达人——Mattermost 主通道，邮箱禁投。
- us-single-point-freedom：关键服务无单点（platform 解钉死含数据迁移）。
- us-edge-multi-live：公网入口多上游多活（Caddy edge）。
- us-disk-pressure-cycles：磁盘压力循环有闸（节点 GC 阈值 + prune 纪律）。
- us-backup-restore-rehearsed：备份恢复演练有周期（runbooks/state-backup-gates.md 已有）。

事实输入：`openspec/changes/tide-dashboard/notes/2026-12-12-ops-blueprint-and-mattermost.md`。
交付物只有 ops.yaml 一个文件；故事的真实交付不冒充（out_of_scope 诚实声明）。

## 判据

- `node scripts/check-product-blueprint.mjs --strict product-blueprints/ops.yaml` rc=0；
- `node scripts/check-product-blueprint.mjs changes --strict` rc=0（全仓关系不破）。
