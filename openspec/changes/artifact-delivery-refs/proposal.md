---
lane: fix
stories:
  - us-wxr-artifact-delivery
---

# Change: artifact-delivery-refs

## Why

蓝图 `product-blueprints/wanxing-runtime.yaml` 的故事 `us-wxr-artifact-delivery`（「交付物走对象存储引用，git 不做大对象总线」）在 `links.changes` 里指向 `artifact-delivery-refs`，但该 change 在基线 `e1041d3c09df3e5abe95636327db16d16dea3fa3` 中不存在，故事的两条验收场景（A1/A2）没有可执行实现与判据，实时缺口扫描因此把故事判为 orphan-link。

本 change 补上该能力的最小可运行闭环与证据载体：

- 交付产物写入对象存储，返回由内容派生的哈希引用 `sha256:<hex>`；
- git 侧只落一份小的引用映射 JSON（产物名 → ref/bucket/key/sha256/bytes），不承载产物字节；
- 对象键由内容哈希确定性派生（`<prefix>/sha256/<hex>`），同一内容重复交付返回同一引用且对象存储只有一份；
- 对象存储不可达（抛错 / 网络错误 / 非 2xx）时显式失败并保留待重试记录，且不写入任何半截引用；
- 对象存储恢复后可按待重试记录重放，只在成功写入对象后才更新引用映射并清除待重试记录。

## Stories

- `us-wxr-artifact-delivery` — 作为运维，我希望交付产物写入对象存储并返回内容哈希引用，git 只存引用映射，以便跨机交付不依赖自建 git HTTP，重复交付天然幂等。

## What Changes

1. `lib/artifact-delivery-refs.js`：新增依赖仅为 `node:*` 与既有 `lib/s3.js` 的交付内核：
   - `sha256Of` / `contentRefForHash` / `objectKeyForHash`：内容哈希与确定性对象键；
   - `deliverArtifact`：先按 `hasObject` 判重（有则跳过 PUT），无则 `putObject`；仅当对象写入成功后原子更新引用映射（同 ref 不重写，保持 git 干净）；失败时返回 `{ ok:false, code, ref:null, pending }`，先把待重试记录原子落盘，引用映射保持原样/不创建；
   - `retryPendingArtifacts`：按待重试记录的 `sourcePath`（或调用方 `resolvePayload`）重读产物，校验 sha256 未变化后才重放；成功才写引用映射并清除待重试记录；
   - `createDirectoryArtifactStore`：本地目录对象存储适配器（本地冒烟/测试）；`createS3ArtifactStore`：复用 `lib/s3.js` 的 S3 SigV4 `s3PutObject` 与 `s3ListObjects` 做存在性探测；
   - `readArtifactRefMap` / `readPendingArtifacts`：引用映射与待重试日志（`artifact-delivery-refs/1`、`artifact-delivery-pending/1`）。
2. `scripts/artifact-delivery.mjs`：运维可执行的薄 CLI（`deliver` / `retry` / `show`），对象存储支持 `--store-dir <dir>` 本地目录或 `ARTIFACT_S3_*` 环境变量，输出 JSON 结果并以 0/1/2 区分成功/显式失败/用法错误。
3. `test/artifact-delivery-refs.test.mjs`：A1/A2 命名的自包含验收用例（真盘对象存储适配器、真 JSON 映射文件、真 S3 适配器连回环关闭端口、CLI 子进程），并覆盖待重试重放与已有映射文件字节不变。
4. `openspec/changes/artifact-delivery-refs/acceptance.yaml`：以 `command-succeeds` 把 `us-wxr-artifact-delivery` 的 `A1`/`A2` 绑定到 `node --test test/artifact-delivery-refs.test.mjs`。
5. `openspec/changes/artifact-delivery-refs/specs/artifact-delivery-refs/spec.md` 规格增量（归档时由 OpenSpec 合并进主规格；不预先创建同名主规格，避免 `openspec validate artifact-delivery-refs --strict` 因 change/spec 同名歧义报错）。

## 判据口径

- A1（交付两次同一引用、对象存储只有一份）：`node --test test/artifact-delivery-refs.test.mjs` 的「A1」用例：同一 `sourcePath` 连续 `deliverArtifact` 两次，两次 `ok:true` 且 `ref` 均为 `sha256:<内容哈希>`；带计数包装的目录对象存储 `putObject` 只被调用 1 次（第二次 `hasObject` 命中跳过 PUT → `deduplicated:true`），存储目录只有 1 个对象文件且内容与产物一致；引用映射文件只有一个条目、不含产物正文且小于 1 KiB；同内容换名再交付仍复用同一 ref 与同一对象。
- A2（对象存储不可达显式失败、保留待重试记录、不写半截引用）：同一测试文件的「A2」用例：
  - 抛 `ECONNREFUSED` 的 store → `ok:false`、`code:ARTIFACT_STORE_UNREACHABLE`、`ref:null`，引用映射文件不存在；待重试日志落盘 1 条记录（含 name/ref/sha256/bytes/status=pending/attempts/lastError/sourcePath），再次失败 attempts 递增且映射仍不存在；store 恢复后 `retryPendingArtifacts` 成功、引用映射此时才写入、待重试记录清空，二次 retry 为 no-op；
  - 已有引用映射文件在另一产物交付失败（PUT 503 → `ARTIFACT_STORE_ERROR`）后字节完全不变；
  - 真 S3 适配器指向回环关闭端口交付 → `ok:false`、`ARTIFACT_STORE_UNREACHABLE`、无映射文件、待重试记录 1 条；
  - CLI `deliver` 对不可达目录存储退出 1、输出 `ok:false`/`ref:null`/`pendingSaved:true` 并保留待重试记录。

## Non-goals

- 不修改 `product-blueprints/wanxing-runtime.yaml`（故事 `links.changes` 已含 `artifact-delivery-refs`，`status` 保持 `ready`，不手改 `verified`）；
- 不修改 `lib/s3.js`、不改既有 artifact ledger / workspace-artifacts / 交接面路由；
- 不接入真实的线上对象存储凭据或真实 S3 bucket（验收以自包含判据 + 真 S3 适配器对回环不可达端点的失败路径为准）；
- 不把产物字节写入 git 或引用映射文件；不实现对象生命周期/GC 策略。

## Impact

- 运行时新增模块：`lib/artifact-delivery-refs.js`（仅被新增 CLI/测试引用，不改既有调用链）；
- 运维入口：`scripts/artifact-delivery.mjs`；
- 测试：`test/artifact-delivery-refs.test.mjs`；
- 规格/证据：`openspec/changes/artifact-delivery-refs/*`（含 delta 规格 `specs/artifact-delivery-refs/spec.md`，主规格由归档流程合并）；
- 文档：`docs/tide/sprints/sprint-1798605728980/pkt-010-change-summary/instance.json`、`docs/tide/sprints/sprint-1798605728980/pkt-010-architecture-impact/instance.json`。