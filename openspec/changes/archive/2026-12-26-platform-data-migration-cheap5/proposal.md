---
story: none
story_exempt_reason: "纯工具/测试基建：platform hostPath 数据迁移（unpin 的真正前置，04:00-06:45 四轮 lane 全部漏掉这一步）——部署面"
---
# Proposal: platform-data-migration-cheap5

## Why（2026-12-12 06:45 实证）

platform 的 hostPath 数据卷（volume "data" → mountPath /data，6.1G、35 个 cell 热库）只存在于
cheap-7。unpin 的四轮 lane 都只动了 selector（调度面），从未迁移数据——06:40 我在 cheap-5 上
起了一个无数据的空实例（/data 88M 骨架），几乎酿成数据面事故。

## What Changes

1. 配 cheap-7 → cheap-5 的 SSH 互信（当前 Permission denied）。
2. rsync /opt/platform → cheap-5:/opt/platform（6.1G，直连 SSH 不走 mesh）。
3. 校验：cell 数、app.db md5、关键表计数与源一致。
4. 切换演练（同日可做）：selector 改 fd-role 多活 → 验证 pod 在 cheap-5 起且数据完整 → 回切
   cheap-7 或保持多活；Caddy 上游随动（5.1 的时机在此之后）。

## 判据

- cheap-5 的 /opt/platform 与 cheap-7 的 cell 数一致、app.db md5 一致；
- selector 多活后新 pod 在 cheap-5 起且 /data/cells 全在；公网 200。
