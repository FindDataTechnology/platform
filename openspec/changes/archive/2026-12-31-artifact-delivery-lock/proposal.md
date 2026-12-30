---
lane: fix
stories:
  - us-wxr-artifact-delivery-locked
---

# Change: artifact-delivery-lock

## Why

蓝图 `product-blueprints/wanxing-runtime.yaml` 的故事 `us-wxr-artifact-delivery-locked`（「交付物引用映射跨进程安全，真实对象存储冒烟」）在 `links.changes` 里指向 `artifact-delivery-lock`，但该 change 在基线 `0f9d3e6611e077aa70a324a3ee99048c44badaec` 中不存在：`lib/artifact-delivery-refs.js` 的引用映射与待重试日志读改写没有跨进程互斥，两个进程并发交付不同 ref 时会互相覆盖（lost update）；真实 S3/RustFS 路径也没有凭据环境实测证据。

本 change 补上该能力的最小可运行闭环与证据载体：

- 以文件锁（`<file>.lock`，`open(..., "wx")` 原子创建 + token 属主校验 + 过期/死 pid/损坏锁的 stale 回收）保护引用映射与待重试日志的读改写；
- 交付结束后不留 `.lock` / `.lock.reclaim` / `.tmp-*` 残留，JSON 仍以临时文件 + rename 原子写入；
- 新增真实 S3/RustFS 兼容 bucket 冒烟脚本：同一内容两次交付返回同一 `sha256` 引用且对象键只有 1 个对象；错误 endpoint 显式失败并保留待重试记录；恢复后 `retryPendingArtifacts` 成功写入并清空 pending；
- 补齐 `us-wxr-artifact-delivery-locked` 的场景声明（A1/A2）与 delta 规格，闭合蓝图 story → change 链路。

## Stories

- `us-wxr-artifact-delivery-locked` — 作为运维，我希望多个进程并发交付同一引用映射不丢更新，并在真实对象存储上冒烟幂等交付与重试，以便并发交付不会写坏引用映射、真实 S3 路径有凭据环境实测证据。

## What Changes

1. `lib/artifact-delivery-refs.js`：
   - 新增 `artifactLockPath` / `acquireArtifactLock` / `withArtifactLock`：同目录 `<file>.lock` 用 `fs.openSync(..., "wx")` 原子创建，内容记录 `schema=artifact-delivery-lock/1`、`pid`、`hostname`、`token`、`createdAt`；争用轮询直到 `lockTimeoutMs`（默认 10000ms），超时抛 `ArtifactDeliveryError("ARTIFACT_LOCK_TIMEOUT")`；同主机持有 pid 已退出、`createdAt` 超过 `lockStaleMs`（默认 30000ms）或损坏锁的 mtime 超过 staleMs 时，在 `<file>.lock.reclaim` 守卫下回收并重试；`release()` 仅在 token 仍匹配时删除锁文件。
   - `deliverArtifact`：对象写入成功后，在 `refsFile` 锁内重读 → 合并条目 → 原子写引用映射（并发不同 ref 全部保留）；失败路径与成功清理路径分别在 `pendingFile` 锁内 upsert/remove 待重试记录；映射锁超时/失败时按显式失败返回 `ok:false`、保留 pending 记录且不写半截引用。
   - `retryPendingArtifacts`：递增 pending 记录（源缺失/内容变化）也在 `pendingFile` 锁内完成；把 `lockTimeoutMs/lockStaleMs/lockPollMs` 透传给 `deliverArtifact`。
2. `scripts/artifact-delivery.mjs`：新增 `--lock-timeout-ms` / `--lock-stale-ms` 参数（非负数字校验），透传 `deliverArtifact` 与 `retryPendingArtifacts`。
3. `scripts/artifact-delivery-s3-smoke.mjs`（新增）：真实 S3/RustFS 兼容 bucket 冒烟（`ARTIFACT_S3_ENDPOINT` / `ARTIFACT_S3_BUCKET` / `ARTIFACT_S3_ACCESS_KEY` / `ARTIFACT_S3_SECRET_KEY`，可选 `ARTIFACT_S3_SMOKE_PREFIX`，默认 `artifacts-smoke/pkt-014`）：同一内容两次交付同 ref 且该内容键对象数 1（`s3GetObject` 读回字节一致）；错误 endpoint（回环关闭端口）交付另一内容显式失败 `ARTIFACT_STORE_UNREACHABLE` + pending 记录且映射无该 ref；恢复后 `retryPendingArtifacts` 成功写入、pending 清空、对象数 1；输出不含凭据的 JSON 摘要。
4. `test/artifact-delivery-refs.test.mjs`：新增 A1 跨进程并发交付用例（5 个 CLI 子进程并发写同一 refs map，全部条目在映射中、原始 JSON 可解析、无 `.lock`/`.tmp-*` 残留）、跨进程锁互斥用例（两个子进程同刻抢锁不交错）、stale 锁回收、活锁不抢占 + 超时显式失败 + 释放后 retry 恢复、并发失败交付保留全部 pending 记录、回环 S3 兼容桩的完整 A2 序列，以及仅在 `ARTIFACT_S3_*` 凭据存在时执行的真实 S3/RustFS 冒烟用例（缺凭据显式 skip）。
5. `openspec/changes/artifact-delivery-lock/`：`proposal.md`（stories 声明）、`acceptance.yaml`（A1/A2 `command-succeeds` 声明）、`tasks.md`、`specs/artifact-delivery-refs/spec.md` delta 规格。

## 判据口径

- A1（两个进程并发向同一引用映射交付不同 ref）：`node --test test/artifact-delivery-refs.test.mjs` 的「A1: concurrent OS processes…」用例：5 个 `node scripts/artifact-delivery.mjs deliver` 子进程并发指向同一 `--refs`/`--pending`/`--store-dir`；全部退出 0 且返回各自 `sha256:<hex>` ref；`fs.readFileSync(refsFile)` 原文 `JSON.parse` 成功且 `refs` 含全部 5 个条目与对应 sha256；对象存储 5 个对象；`git` 目录无 `.lock`/`.lock.reclaim`/`.tmp-*` 残留。另有「A1: cross-process lock serializes critical sections」用就绪屏障让两个 OS 进程同刻抢同一锁并持锁 250ms，日志严格为 `enter:X → exit:X → enter:Y → exit:Y` 无交错。
- A2（真实 S3/RustFS 兼容 bucket 冒烟）：`node scripts/artifact-delivery-s3-smoke.mjs`（环境提供 `ARTIFACT_S3_*` 凭据）退出 0 且输出 `ok:true`：第一次/第二次交付同 ref、`secondDeduplicated:true`、该内容键在 bucket 中恰好 1 个对象且读回字节一致；错误 endpoint 返回 `code:ARTIFACT_STORE_UNREACHABLE`、`pendingSaved:true`、`mapHasRetryRefAfterFailure:false`、pending 1 条 `status:pending`；`retryPendingArtifacts` 后 `attempted:1`/`delivered:1`/`remaining:0`，映射同时含两条 ref，重试对象键在 bucket 中恰好 1 个。`node --test test/artifact-delivery-refs.test.mjs` 在带凭据环境实测 13/13 通过（含该真实冒烟用例）；无凭据环境该用例显式 skip，仍有回环 S3 兼容桩用例覆盖同序列。

## Non-goals

- 不修改 `product-blueprints/wanxing-runtime.yaml`（故事 `links.changes` 已含 `artifact-delivery-lock`，`status` 保持 `ready`，不手改 `verified`）；
- 不修改 `lib/s3.js`、不改引用映射 JSON schema 字段或对象键派生规则；
- 不接入对象生命周期/清理策略（冒烟对象留在专用前缀 `artifacts-smoke/pkt-014/` 下，因 `lib/s3.js` 无删除接口）；
- 不引入外部锁服务或第三方依赖（仅用 `node:*` 与既有 `lib/s3.js`）。

## Impact

- 运行时模块：`lib/artifact-delivery-refs.js`（导出新增 `artifactLockPath` / `acquireArtifactLock` / `withArtifactLock` 与锁常量；既有导出语义保持兼容）；
- 运维入口：`scripts/artifact-delivery.mjs`（新增锁参数）、`scripts/artifact-delivery-s3-smoke.mjs`（真实 S3/RustFS 冒烟）；
- 测试：`test/artifact-delivery-refs.test.mjs`（新增并发/锁/stale/超时/回环 S3 桩/真实 S3 条件用例）；
- 规格/证据：`openspec/changes/artifact-delivery-lock/*`（含 delta 规格 `specs/artifact-delivery-refs/spec.md`）；
- 文档：`docs/tide/sprints/sprint-1798655533243/pkt-014-change-summary/instance.json`、`docs/tide/sprints/sprint-1798655533243/pkt-014-architecture-impact/instance.json`。
