# Delta for artifact-delivery-refs

## Purpose

为 `artifact-delivery-refs` 机制补齐故事 `us-wxr-artifact-delivery-locked` 的跨进程安全与真实对象存储冒烟契约：多个 OS 进程并发交付同一引用映射不丢更新、JSON 完整且锁文件不残留；在带凭据的真实 S3/RustFS 兼容 bucket 上验证幂等交付、错误 endpoint 显式失败保留待重试记录、恢复后 retry 成功写入。

## ADDED Requirements

### Requirement: 引用映射与待重试日志的跨进程读改写受文件锁保护

`lib/artifact-delivery-refs.js` SHALL 用同级 `<file>.lock`（`openSync(..., "wx")` 原子创建，记录 pid/hostname/token/createdAt）串行化引用映射与待重试日志的读改写；争用轮询等待至多 `lockTimeoutMs`（默认 10000ms），超时 MUST 以 `ARTIFACT_LOCK_TIMEOUT` 显式失败且不抢占活锁；锁过期（`staleMs` 默认 30000ms）、同主机持有 pid 已退出或损坏锁 mtime 超过 `staleMs` 时 SHALL 经 `<file>.lock.reclaim` 守卫回收；释放 MUST 校验 token，结束后 MUST NOT 残留 `.lock`/`.lock.reclaim`/`.tmp-*` 文件，引用映射仍以临时文件 + rename 原子写入。

#### Scenario: A1 两个进程并发向同一引用映射交付不同 ref
- **GIVEN** 两个（或更多）OS 进程并发执行 `node scripts/artifact-delivery.mjs deliver`，指向同一 `--refs` / `--pending` 文件与同一目录对象存储
- **WHEN** 同时运行交付（`node --test test/artifact-delivery-refs.test.mjs` 的「A1: concurrent OS processes…」用例）
- **THEN** 每个进程退出 0 且返回各自 `sha256:<hex>` 引用；最终引用映射是完整可解析 JSON 且包含全部交付条目与对应 sha256；对象存储每个内容一个对象；结束后目录无 `.lock` / `.lock.reclaim` / `.tmp-*` 残留；跨进程锁互斥屏障用例日志严格成对不交错

### Requirement: 真实 S3/RustFS 兼容对象存储上的幂等交付与失败重试冒烟

`scripts/artifact-delivery-s3-smoke.mjs` SHALL 在提供 `ARTIFACT_S3_*` 凭据时对真实 S3/RustFS 兼容 bucket 冒烟：同内容连续交付两次 MUST 返回同一 `sha256:<hex>` 引用且该内容键只有 1 个对象；错误 endpoint 交付 MUST 显式失败（`ARTIFACT_STORE_UNREACHABLE`、`ref=null`、pending 记录保留、不写映射）；恢复后 `retryPendingArtifacts` MUST 写入引用、清空 pending 且该对象恰好 1 份。缺凭据时测试 MUST 显式 skip 并保留回环 S3 兼容桩用例。

#### Scenario: A2 真实 bucket 冒烟：两次交付同 ref 单对象、错误 endpoint 失败留 pending、恢复后 retry 成功
- **GIVEN** 一个可达的真实 S3/RustFS 兼容 bucket 与凭据（`ARTIFACT_S3_*` 环境变量）
- **WHEN** 运行 `node scripts/artifact-delivery-s3-smoke.mjs`（以及带凭据运行 `node --test test/artifact-delivery-refs.test.mjs`）
- **THEN** 退出 0 / 用例 pass：摘要 `ok:true`、两次交付同 ref 且 `secondDeduplicated:true`、该内容键对象数 1、错误 endpoint `ARTIFACT_STORE_UNREACHABLE` + `pendingSaved:true` + `mapHasRetryRefAfterFailure:false` + pending 1 条、retry 后 `attempted:1` / `delivered:1` / `remaining:0` 且该对象键对象数 1

### Requirement: 故事场景声明与蓝图链路闭合

`openspec/changes/artifact-delivery-lock/acceptance.yaml` SHALL 以 `command-succeeds` 将 `us-wxr-artifact-delivery-locked` 的 `A1`/`A2` 绑定到 `node --test test/artifact-delivery-refs.test.mjs`；`product-blueprints/wanxing-runtime.yaml` 的 `links.changes` 已含 `artifact-delivery-lock`，故事 `status` MUST 保持 `ready`（不手改 `verified`）。

#### Scenario: 场景声明与蓝图关系校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs artifact-delivery-lock` 与 `node scripts/check-product-blueprint.mjs product-blueprints/wanxing-runtime.yaml --strict`
- **THEN** 2 条场景声明全部 valid 且蓝图 strict OK，该故事不再出现 `RELATION_CHANGE_UNKNOWN`
