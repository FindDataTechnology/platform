---
story: none
story_exempt_reason: "纯工具/测试基建：platform 部署单点钉死的根治（cheap-7 DiskPressure 第三发）——部署面，用户故事归属部署仓运维"
---

# Proposal: platform-single-node-unpin

## Why（2026-12-12 02:45 实测，第三次发作）

platform 部署的 nodeSelector 钉死 `kubernetes.io/hostname: cheap-7`。cheap-7
DiskPressure=True（30G 盘 84%：containerd overlayfs 8.9G + /opt/platform 6.1G +
/opt/platform-backup-scratch 里的 1.5G WAL〔崩溃 pod 残留，勿直删〕）→ taint 驱逐全部
platform pod → 新 pod 0/7 nodes available 永久 Pending → 公网面 502 + 快照谱系判据
判不出（SNAPSHOT_SKIP_LINEAGE_CHECK 被迫连用两次——F5 的活体证据）。

## What Changes

1. **止血（发布岗执行）**：cheap-7 清盘（containerd content prune / 死 pod 已由协调者
   点名删除 12 个；WAL 需 platform 恢复后自身 checkpoint，勿 rm）；确认 taint 解除、
   platform 回 Running。
2. **根治**：fd-infra-deploy 里 platform 的 nodeSelector 从单节点钉死改为
   「标签选择器 + 至少两节点容忍」；hostPath /opt/platform 的节点亲和随之调整
   （或迁 PVC）。
3. cheap-7 的 image-gc 阈值重定（84% 触发已太晚）。

## 判据

- platform 在 cheap-7 taint 时仍能调度到其他节点（draIn 演练）
- 公网面 502 → 200；快照谱系判据读 pod 成功

## 追加活体证据（2026-12-17 01:4x）

第四次发作，且与发版直接相撞：滚 platform `sha-1b0e074`（知识线上产）时，
cheap-7 触发 ephemeral-storage eviction（available 2.3G < 阈值 2.5G），
新 pod 被驱逐 → DiskPressure 污点挂上 → 新 RS 的替代 pod 永久 Pending
（0/8 nodes：其余节点不匹配 nodeSelector 钉死的 cheap-7）。发版被磁盘卡住
——印证第 2 条根治项（nodeSelector 两节点容忍 / hostPath 迁 PVC）不是可选优化。
本次现场处置：k3s crictl rmi --prune（镜像 12G→腾出约 1G）+ 等 kubelet 复评。

## 活体证据 #5（2026-12-17 晚，节点整机失联）

cheap-7 18:21 整机 NotReady（kubelet 停止上报、SSH 不可达）。platform 与 agent-runner-c
硬钉该节点 → 全站 0 pod。hotfix（17c5637a）把两份清单切到 cheap-8 后暴露**第二层耦合**：
- cheap-8 的 hostPath `/opt/platform` 属主是 root（cheap-7 上是 1000:1000），pod 以 uid 1000
  运行 → `mkdir /data/auth` EACCES → CrashLoop。**nodeSelector 是显式的一半，hostPath 的
  属主/数据是隐式的一半**——单纯换节点起不来，单机钉死实际上是「节点 + 该节点的数据」两个钉子。
- cheap-8 的 `/opt/platform` 是 12-05 的陈旧副本（非 cheap-7 的 6.5G 活数据）——即便跑起来
  也是空库。即：**这个部署形态没有「漂移」选项，只有「原地」和「重建」。**
