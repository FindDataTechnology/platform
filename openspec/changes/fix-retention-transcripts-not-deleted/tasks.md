# Tasks

## 1. 共享删除实现

- [x] 1.1 `server/custody-retention.js` 新增 `transcriptSessionsRoot()`（`DSH_HOME/sessions`，回退 `PLATFORM_DATA_DIR/../dsh/sessions`）与 `removeTranscriptDirs(ids)`；逐 scope 删 `<root>/<scope>/<id>`，单个失败不致命。
- [x] 1.2 `server/routes/custody.js` 的 `includeTranscripts` 分支改为调用该函数（行为不变，去掉重复实现）。

## 2. 清扫接线

- [x] 2.1 `pruneByPolicy` 在 `applyPrune` 后删除 `result.transcripts`，把 `transcriptsRemoved` 写入 `lastSweep` 与返回值。
- [x] 2.2 文件头注释更新：transcripts 不再是「本模块一行都不碰」（那正是缺陷）。

## 3. 验收

- [x] 3.1 `scripts/test-chat-retention.mjs`：旧 cron 会话被策略剪掉 → 行与转录目录都消失；窗口内 cron → 行与转录都保留。
- [x] 3.2 负例：无策略命中时 `removed:0`、`transcriptsRemoved:0`，不抛错（既有 `status read` / `empty window` 用例同时回归）。
- [x] 3.3 定向测试 `node --test scripts/test-chat-retention.mjs test/custody-retention.test.mjs test/custody-retention-tick.test.mjs test/custody-routes.test.mjs test/custody-storage-summary.test.mjs` 全绿。
