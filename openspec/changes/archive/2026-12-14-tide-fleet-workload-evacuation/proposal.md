---
stories: [us-workload-evacuable]
---
# Proposal: tide-fleet-workload-evacuation

## Why（用户 2026-12-13；结构性超配的布局解）

cheap-7（7.8G）承载浏览器族（steel/chromium/playwright）+ livekit-test + platform 等，
limits 总和 281%。`tide-node-memory-budget` 只压账面（limits），本 change 做布局：
把内存大户迁到 8G 类节点，让小节点只承载与其内存相称的服务。

## What Changes

1. **迁移清单**：livekit-test → 8G 节点（cheap-4/6/8 择一，按现有空闲与磁盘定）；
   steel/浏览器族按实际部署形态评估（若为 DaemonSet 则改为按节点标签的 Deployment）。
2. **迁移前后对照**：每节点 Σ limits / capacity 对照表；source 节点 OOM 事件数迁移前 2h vs 迁移后 2h。
3. **不动**：platform 的 hostPath 数据（那是 `platform-data-migration-cheap5` 的范围）。

## 判据（对应蓝图 us-workload-evacuable A1-A2）

- A1：迁移后 cheap-7 不再承载 >4G 的大户；对照表前后各一份。
- A2：迁移后 2h 窗口 OOM 事件 = 0 且迁移前同窗 > 0（两窗都 0 判「无区分度」不记绿）。
