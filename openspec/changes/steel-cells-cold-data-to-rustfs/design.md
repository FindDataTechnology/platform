# Design: steel-cells-cold-data-to-rustfs

## Context

cheap-7（30G）同时承载 containerd 镜像库（8.8G，Steel Chromium ≈7G）与 48 个 cell 的 hostPath
数据（`/opt/platform/cells` 4.8G + data 925M）。2026-12-10 Steel pod 因 `ephemeral-storage`
被驱逐；2026-12-12 12:41Z 同节点再次发生驱逐（本次实施期间实测 `freeRatio=0.083`、
kubelet `DiskPressure=True`）。热库不能走（cell 进程 mmap 读写），冷的一半可以。

## Goals / Non-goals

- 目标：把 `dsh/sessions`、`exports`、`workspace/browser` 三类**写完一次、偶尔读**的数据
  按保留窗口归档到 RustFS，本地只留窗口内副本；归档必须**可判落地**；远端不可达必须
  与"数据不存在"区分。
- 非目标：不替换本地层（热库原样）、不引入 AWS SDK（复用 `lib/s3.js` 手写 SigV4）、
  不在节点上手工 `rm`、不改任何在线读路径的语义。

## Decisions

1. **归档直读原文件，零暂存**（`tar -P --no-recursion -T <listfile>`）。
   暂存树把写入翻倍——在它要救的那块盘上。2026-12-12 的首次演练（旧实现先 copy 到
   tmp 再 tar）把 874MB 的 cell 转录压出了 2× 写入，8 分钟后节点驱逐了 platform pod；
   改为直读后同一演练 85KB 归档 3 文件、无副本。另加前置闸：tmp 可用空间 < 输入字节
   即拒跑（`insufficient_temp_space`），不让归档自己成为驱逐诱因。

2. **PUT 200 不算数，listing 才是判据**（`s3ListObjects`，ListObjectsV2）。
   一次 200 是服务端的口头保证；对象出现在 listing 里才是桶里的事实。
   未确认 → `verify_failed`，且**阻断 prune**。

3. **删除只走一条路，且只删"这次归档覆盖的那批"**（`pruneLocal`）。
   archive 结果带着精确 selection；不在 prune 时重新 plan——重新 plan 会把
   "上传后才变冷"的文件删掉（从未归档、却消失了）。窗口 0 = 全域回滚（全本地）：
   cutoff 取 `-Infinity`，什么都不选、不传、不删。

4. **读面四态，不合并**：`present` / `absent`(404) / `offsite_unavailable`(0/401/403/5xx)
   / 本地路径。把"问不到"塌缩成"不存在"正是 spec 禁止的那一种谎。
   读回对瞬时 5xx 有界重试（2 次），404 是终局、不重试。

5. **容量闸显式化**：`classifyDiskPressure`（near<30%、over<15%，远高于 kubelet 的
   evictionHard 5%——等到 5% 已经在被驱逐了）；`shouldArchiveOnPressure` 决定
   CLI 是否自动跑；`--force` 可忽略。阈值在真实节点上实测会红（over@8.3%）。

6. **目标与桶**：`CELL_COLD_S3_*` → `CUSTODY_S3_*` → `MEETING_RECORDING_*` 回退链
   （与 knowledge-backup / custody-backup 同型）。实测该 RustFS（100.64.0.11:9000）
   没有 `livekit-recordings` 桶；归档桶用 `platform-sessions`（`CELL_COLD_S3_BUCKET` 覆盖）。
   key：`cell-cold-data/<cellId>/<yyyy-mm-dd>/<yyyyMMddTHHmm>Z.tar.gz`。

## Risks

- **调度未接线**：本 change 的改动面（白名单）不含 k8s/ 或 scripts/，自动定时
  （CronJob 调 CLI）留给部署面；当前只有手动/外部调度可跑 → 不宣称"闭环"，只宣称
  归档链与读面在真实设施上验过。
- 归档对象是 tar.gz（含绝对路径条目）：恢复时需要重写前缀；这是调用方决定，
  archive 保持自描述。
- 桶内对象的生命周期（过期/清理）不在本 change 内；RustFS 侧策略另议。

## Migration

- 落地顺序：先在单 cell 上 `--force` 跑一次（本 change 的验收即此形状），确认桶内对象与
  读回；再把 `CELL_COLD_RETENTION_DAYS` 调到期望窗口并接调度。
- 回滚：`CELL_COLD_RETENTION_DAYS=0`（全本地、不删）；已归档对象保留在桶里不影响本地读。
