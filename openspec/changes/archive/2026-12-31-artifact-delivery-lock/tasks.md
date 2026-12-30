# Tasks

## 1. 实现与证据载体

- [x] 1.1 `lib/artifact-delivery-refs.js`：新增跨进程文件锁原语（`artifactLockPath` / `acquireArtifactLock` / `withArtifactLock`；`wx` 原子创建、token 属主释放、超时 `ARTIFACT_LOCK_TIMEOUT`、死 pid/过期/损坏锁经 `.lock.reclaim` 守卫回收）
- [x] 1.2 `lib/artifact-delivery-refs.js`：`deliverArtifact` 成功路径在 `refsFile` 锁内重读-合并-原子写引用映射；失败/清理路径在 `pendingFile` 锁内 upsert/remove 待重试记录；映射锁失败按显式失败返回并保留 pending；`retryPendingArtifacts` 的 pending 递增与锁参数透传
- [x] 1.3 `scripts/artifact-delivery.mjs`：新增 `--lock-timeout-ms` / `--lock-stale-ms` 参数并透传
- [x] 1.4 `scripts/artifact-delivery-s3-smoke.mjs`：真实 S3/RustFS 兼容 bucket 冒烟（同内容两次同 ref + 单对象读回一致；错误 endpoint 显式失败 + pending；恢复后 retry 成功 + pending 清空）
- [x] 1.5 `test/artifact-delivery-refs.test.mjs`：A1 并发 CLI 子进程用例、跨进程锁互斥屏障用例、stale 回收/活锁超时/并发 pending/回环 S3 兼容桩用例，以及凭据环境才执行的真实 S3/RustFS 冒烟用例
- [x] 1.6 `openspec/changes/artifact-delivery-lock/`：proposal、acceptance.yaml、tasks.md、delta 规格 `specs/artifact-delivery-refs/spec.md`
- [x] 1.7 补全 `docs/tide/sprints/sprint-1798655533243/pkt-014-change-summary/instance.json` 与 `pkt-014-architecture-impact/instance.json`（status=review）

## 2. 验证

- [x] 2.1 `node --test test/artifact-delivery-refs.test.mjs`（无凭据）→ tests 13 / pass 12 / fail 0 / skipped 1（真实 S3 用例显式 skip）
- [x] 2.2 带 `ARTIFACT_S3_*` 凭据运行 `node scripts/artifact-delivery-s3-smoke.mjs` → exit 0、`ok:true`（真实 RustFS bucket `platform-sessions`，prefix `artifacts-smoke/pkt-014`）
- [x] 2.3 带 `ARTIFACT_S3_*` 凭据运行 `node --test test/artifact-delivery-refs.test.mjs` → tests 13 / pass 13 / fail 0 / skipped 0
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs artifact-delivery-lock` → 2 scenario declaration(s) valid
- [x] 2.5 `openspec validate artifact-delivery-lock --strict` → valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs product-blueprints/wanxing-runtime.yaml --strict` → OK
- [x] 2.7 文档对象校验（`validateObjectDocument`）+ `git diff --check`

## Workflow follow-up

- 归档时由 OpenSpec 将 delta 规格合并进 `openspec/specs/artifact-delivery-refs/spec.md`；故事 `us-wxr-artifact-delivery-locked` 的 `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算，不手改 `verified`。
- 真实 S3/RustFS 冒烟凭据从部署侧运行时环境（`ARTIFACT_S3_*`）注入，不写入仓库；冒烟对象保留在专用前缀 `artifacts-smoke/pkt-014/`（`lib/s3.js` 未提供删除接口）。

## 4. 真实对象存储冒烟补证（2026-12-31）

- [x] 4.1 用 fd-prod 集群 `rustfs-backup-key` 凭据对真实 RustFS `http://100.64.0.10:9000` bucket `fd-file`、prefix `artifacts-smoke/wxr-v6` 运行 `node scripts/artifact-delivery-s3-smoke.mjs --prefix artifacts-smoke/wxr-v6` → `ok: true`：
  - 同一 payload 交付两次返回同一 `sha256:7c055f95…` 引用，`secondDeduplicated: true`，`objectCountForRef: 1`；
  - 错误 endpoint 显式失败 `ARTIFACT_STORE_UNREACHABLE` 且 `pendingSaved: true`（attempts=1），引用映射未写入；
  - 恢复 retry 成功写入 `sha256:ca74955b…`，`delivered: 1`、`remaining: 0`、`objectCountForRef: 1`。
