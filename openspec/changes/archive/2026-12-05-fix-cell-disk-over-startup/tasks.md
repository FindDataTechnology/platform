# Tasks

## 1. 默认值

- [x] 1.1 `gateway/cell-disk.js`：`DISK_DEFAULTS` hard 8 GiB / soft 4 GiB，注释写明 2026-12-05 实测 3.9 GiB。

## 2. over 不再锁死启动

- [x] 2.1 `gateway/spawner.js` `gateOverCell`：两处 `throw overLimitError` 改为告警放行（运行态/淘汰后仍 over 都照常启动），告警文本复用 `overDiskWarningMessage`（含 cell id、字节、限额、建议动作）。

## 3. 写入侧拦增长

- [x] 3.1 `gateway/cell-disk.js`：新增 `overDiskError` / `refuseDiskOverWrite` / `overDiskWarningMessage`（`refuseDiskOverWrite` 抛 `cell_disk_over_limit` + 429 + 中文 friendly）。
- [x] 3.2 `server/routes/documents.js`：cell 进程内读自身预算，over 时拒绝文档上传（新的重型写入），错误经 `publicErrorFor` 以 429 友好返回。

## 4. 测试与纪律

- [x] 4.1 `scripts/test-cell-disk-over-startup.mjs`：a/b/c 三组断言；旧代码上运行 a/b 红（`hard raised from 2 GiB` 等），修复后 4/4 绿。
- [x] 4.2 既有 `scripts/test-cell-disk-budget.mjs` 6/6 绿（默认值改了但测试读同一常量）。
- [x] 4.3 change validate --strict 通过后非 force 推 gitee/main，再归档。