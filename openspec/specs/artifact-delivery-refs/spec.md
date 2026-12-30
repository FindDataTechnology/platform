# artifact-delivery-refs Specification

## Purpose
为蓝图故事 `us-wxr-artifact-delivery` 补齐「交付物走对象存储引用，git 不做大对象总线」的最小可运行闭环与可复跑判据：交付产物按内容哈希写入对象存储并返回 `sha256:<hex>` 引用；git 只保存小的引用映射；重复交付天然幂等；对象存储不可达时显式失败、保留待重试记录且不写入半截引用。

## Requirements

### Requirement: 交付产物按内容哈希写入对象存储且重复交付幂等

`lib/artifact-delivery-refs.js` 的 `deliverArtifact` SHALL 对交付产物计算 sha256，导出内容哈希引用 `sha256:<hex>`，并以确定性对象键 `<prefix>/sha256/<hex>` 写入对象存储；同一内容重复交付 MUST 返回同一 `ref`，对象存储 MUST 只保留一份对象（存在性探测命中时跳过 PUT，缺失探测时向同一内容键写幂等）。仅当对象写入成功后，SHALL 以原子写更新 git 侧引用映射（`artifact-delivery-refs/1`：产物名 → `{ref, sha256, bytes, bucket, key, contentType, deliveredAt}`）；同一产物已指向同一 `ref` 时 MUST NOT 重写映射条目。

#### Scenario: A1 一个交付产物交付两次返回同一内容哈希引用且对象存储只有一份
- **GIVEN** 一个磁盘上的交付产物文件与目录对象存储适配器（带 put/has 计数），以及独立的引用映射与待重试日志路径
- **WHEN** 以同一产物名与内容连续调用 `deliverArtifact` 两次（并另行换名交付同一内容一次）
- **THEN** 两次均 `ok:true` 且 `ref` 同为 `sha256:<sha256(body)>`；`putObject` 只被调用 1 次（第二次 `hasObject` 命中，`deduplicated:true`）；对象存储目录只有 1 个内容寻址对象文件且字节与产物一致；引用映射只有一个条目、只含引用元数据（不含产物正文、体积小于 1 KiB）；换名交付返回同一 `ref` 与同一对象且不再 PUT

### Requirement: 对象存储不可达时显式失败、保留待重试记录且不写入半截引用

`deliverArtifact` SHALL 在对象存储不可达（`hasObject`/`putObject` 抛错、网络错误或非 2xx 响应）时返回 `{ ok:false, code, error, ref:null, pending }`，把待重试记录（`artifact-delivery-pending/1`，含 `name`/`ref`/`sha256`/`bytes`/`bucket`/`key`/`sourcePath`/`status:"pending"`/`attempts`/`lastCode`/`lastError`）原子落盘，并且 MUST NOT 创建或修改引用映射文件（既有映射文件保持字节不变），不得写入半截引用。`retryPendingArtifacts` SHALL 在对象存储恢复后按 `sourcePath`（或调用方 `resolvePayload`）重读产物并校验 sha256 未变化，只有成功写入对象后才更新引用映射并清除对应待重试记录。

#### Scenario: A2 对象存储不可达时显式失败并保留待重试记录，不写入半截引用
- **GIVEN** 一个交付产物、引用映射路径与待重试日志路径，对象存储不可达（抛 `ECONNREFUSED` 的 store、PUT 返回 503 的 store，或指向回环关闭端口的 `createS3ArtifactStore`）
- **WHEN** 调用 `deliverArtifact` 交付该产物
- **THEN** 返回 `ok:false`、`ref:null`、`code:ARTIFACT_STORE_UNREACHABLE` 或 `ARTIFACT_STORE_ERROR`、`pendingSaved:true`；引用映射文件未被创建（已有映射文件字节不变）；待重试日志存在 1 条 `status:"pending"` 记录且含 `ref`/`sha256`/`attempts`/`lastError`/`sourcePath`；再次失败仅递增 `attempts` 仍不写映射；对象存储恢复后 `retryPendingArtifacts` 成功投递、写入引用映射并清空待重试记录，二次重试为 no-op；CLI `deliver` 对不可达存储退出码 1 并输出 JSON 失败结果与待重试记录

### Requirement: 引用映射只承载引用元数据且可经运维 CLI 执行

git 侧引用映射文件 SHALL 只保存产物名到内容哈希引用及其对象定位元数据（`bucket`/`key`/`sha256`/`bytes`），MUST NOT 包含交付产物字节；`scripts/artifact-delivery.mjs` SHALL 提供可执行 `deliver`/`retry`/`show` 子命令，支持 `--store-dir` 本地目录对象存储或 `ARTIFACT_S3_*` 环境变量的 S3 适配器，输出 JSON 结果并以退出码 0（成功）/1（显式失败且保留待重试记录）/2（用法或配置错误）区分结果。

#### Scenario: 运维经 CLI 交付两次后查看引用映射与待重试状态
- **GIVEN** 一个交付产物文件、引用映射路径、待重试日志路径与目录对象存储路径
- **WHEN** 连续运行两次 `node scripts/artifact-delivery.mjs deliver --name <name> --file <file> --refs <refs> --pending <pending> --store-dir <dir>`，再运行 `show`，最后对不可达存储运行一次 `deliver`
- **THEN** 两次 `deliver` 退出 0 且输出同一 `ref`（第二次 `deduplicated:true`）；对象存储只有 1 个对象；`show` 的引用映射含该产物条目且待重试为空；不可达存储的 `deliver` 退出 1、输出 `ok:false`/`ref:null`/`pendingSaved:true`，待重试日志新增对应 `pending` 记录且引用映射不变

### Requirement: 故事场景声明与蓝图双侧登记

`openspec/changes/artifact-delivery-refs/acceptance.yaml` SHALL 以 `command-succeeds` 将 `us-wxr-artifact-delivery` 的 `A1`/`A2` 绑定到 `node --test test/artifact-delivery-refs.test.mjs`；`product-blueprints/wanxing-runtime.yaml` 的 `links.changes` 已含 `artifact-delivery-refs`，故事 `status` MUST 保持 `ready`（不手改 `verified`）。

#### Scenario: 场景声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs artifact-delivery-refs`
- **THEN** 2 条 dotted 场景声明全部 valid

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
