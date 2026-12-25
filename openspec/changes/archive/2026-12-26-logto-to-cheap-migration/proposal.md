---
story: none
story_exempt_reason: "纯工具/测试基建：基础设施迁移：IdP 从超载单机搬入廉价舰队（用户明确方向「所有服务集中 cheap1+cheap4-9，其余空出来」）"
---

# Proposal: logto-to-cheap-migration

## Why（2026-12-17 一昼夜两次全站故障的根因收敛）

`auth.finddatatech.cloud`（Logto）至今跑在 **guangzhou-xinru 的 docker** 里——
一台 3GB 内存、40G 盘的机器，同时扛 k3s + docker + canonical PG + Logto 四套负载。

2026-12-17 两次全站故障实证：

1. **上午**：xinru 盘 100%（备份轮换从未执行，13 份 dump 塞满）→ PG 崩溃恢复
   `PANIC: No space left on device` → Logto 500 → platform CrashLoop → **全站 502** 20+ 分钟。
2. **下午/晚间**：盘清到 66% 后，`fd-logto` 容器健康、本地 3001 直连 200，但
   公网仍 502——同机 **内存只剩 91MB free**，mesh 转发链路（china-cheap-1 nginx →
   caddy:8444 → 100.64.0.3:3001）在内存压力下超时。链路的容器端无病、宿主端无
   病、组合起来有病——这是「单机超载」的教科书形态。

用户方向原文：「我希望所有的服务重新构造，集中在 cheap1 和 cheap4-9 这几台
服务器全面承载，其余的服务器空出来」。IdP 是这条方向上**收益最大、风险最小**
的第一步：它是全站登录的唯一入口，任何抖动把 blast radius 放大到整站。

## What Changes

1. **Logto + 它的 Postgres 进 cheap 集群**（`fd-prod` ns）：Deployment 照
   `fd-services` chart；PG 用集群内 StatefulSet + 现有备份链（pg_dump 接进
   fd-open-data 备份的同级 cronjob）；数据从 xinru 的 docker PG 迁一次。
2. **域名转发链改短**：`auth.finddatatech.cloud` 的 edge 上游从
   `100.64.0.3:3001`（mesh 跨机）改为集群内 Service（edge → ClusterIP），
   删掉 china-cheap-1 的 caddy:8444 段与 nginx 的 auth server block 依赖。
3. **回滚**：edge 上游切回 `100.64.0.3:3001`（xinru 容器保留一个版本周期）。

## 判据（真数据变红）

- `auth.finddatatech.cloud/oidc/.well-known/openid-configuration` = 200，
  且 platform 重启后能过 auth 启动（真登录走通）；
- 迁移期窗口：旧容器停 5 分钟内新链 200；回滚演练一次成功；
- xinru 卸载 Logto+PG 后内存 free ≥800MB（今天 91MB 的直接对照）。
