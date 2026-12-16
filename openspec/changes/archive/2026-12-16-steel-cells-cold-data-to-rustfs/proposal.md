# Proposal: steel-cells-cold-data-to-rustfs

## Why

cheap 舰队的节点盘正被"运行态数据"挤占，弱节点上已经出过事：

- 2026-12-10 实测 cheap-7：`/opt/platform/cells` **4.8G**（36 个 cell 目录，最大单 cell 118M）+ `/opt/platform/data` 925M + 备份 61M；与此同时 containerd 镜像库 8.8G（Steel 的 Chromium 镜像就占 ~7G）。当天 Steel pod 曾因 `ephemeral-storage` 被 kubelet 驱逐（已用显式 resource 声明止住），根因是**节点盘同时承担镜像缓存与热数据**。
- 这套数据本来就有离站去处：RustFS 已在 `windows-laptop`（`http://100.64.0.10:9000`）常驻，平台的备份/离站镜像已走它（`lib/s3.js` 手写 SigV4 已对真 RustFS 验过 PUT/ListBuckets 200；`fd-erp-vertical-api`、sink-freshness 的 R4 都读它）。
- 用户的判断（2026-12-10）：「rustfs 直接用 windows 的机器不就行了」——冷数据不该堆在跑 pod 的节点本地盘。

## What Changes

- **区分冷热**：`<CELL_DATA_ROOT>/<cell16hex>/data/data/app.db` 是**热库**（cell 进程直接 mmap 读写，不能搬走）；目标是让**冷的部分**离开本地盘：
  - 会话历史、trace/usage 归档、导出产物（`generated/`）、knowledge 备份——这些是"写完一次、偶尔读"的数据，迁 RustFS（S3 兼容）。
- **新增离站层（不是替换本地层）**：cell 仍保留本地热库；冷表按现有 `lib/s3.js` 的 SigV4 通道定期归档到 RustFS，本地只留一个可配置的保留窗口（例如最近 N 天），更早的按需远端回读。
- **容量闸**：节点 `ephemeral-storage`/磁盘水位作为显式判据——超线先触发归档+本地清理，而不是等 kubelet 驱逐 pod。
- **不动的**：cell 的热库、平台存储层接口形状、任何在线读写路径的语义（冷读多一跳远端，且必须可判"远端不可达 ≠ 数据不存在"）。

## Capabilities

### New Capabilities
- `cell-cold-data-offsite`：cell 冷数据（历史/trace/导出/备份）按保留窗口归档到 RustFS，本地只留热窗口；远端不可达时如实报 `offsite_unavailable`，不伪造空数据。

### Modified Capabilities
- `facet-browser-capability-domain`：无行为变化；本 change 只为它所在的节点释放磁盘空间（Steel 镜像 + cells 共存是本次驱逐的直接诱因）。

## Impact

- **Affected specs**: 新增 `cell-cold-data-offsite`。
- **Affected code**（预估，落地时以 explore 为准）：`lib/cell-lifecycle.js`（cell 目录布局）、`lib/s3.js`（复用，不新写 SDK）、一处定时归档任务（现有 sink-freshness 同型）、cell 内冷读路径（多一跳远端回读 + `offsite_unavailable` 分支）。
- **不接受的做法**：把热 SQLite 直接放 S3（延迟与一致性都不成立）；在节点上手工 `rm` 冷数据（无台账，不可回读）。
- **回滚**：归档只增不删是默认；删除本地副本走保留窗口，窗口可置 0 退回"全本地"。
